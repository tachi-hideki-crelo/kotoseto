import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Context, Env } from "../packages/api/src/context";
import { createReport } from "../packages/api/src/reports";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { reserveMail } from "../packages/auth/src/email";

const SECRET = "local-only-report-test-secret-not-a-production-key";
const op = () => crypto.randomUUID();
const mails = new Map<
  string,
  { to: string[]; subject: string; text: string }
>();
let mf: Miniflare, db: D1Database;
function client(user = "demo-owner"): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return mf.dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
const owner = client(),
  member = client("demo-member"),
  outsider = client("demo-outsider");
const run = (query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .run();
const all = <T>(query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .all<T>()
    .then((result) => result.results);
const reportMails = () =>
  [...mails.entries()].filter(([key]) => key.startsWith("report:"));
async function addMessage(
  id: string,
  body: string,
  author = "demo-member",
  project = "project-web",
) {
  await run(
    "INSERT INTO messages(id,project_id,author_id,body,mentions,created_at,updated_at) VALUES(?,?,?,?,'[]',?,?)",
    id,
    project,
    author,
    body,
    new Date().toISOString(),
    new Date().toISOString(),
  );
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
async function direct(
  user = {
    id: "demo-owner",
    email: "owner@example.test",
    name: "テスト管理者",
    image: null,
  },
  env: Record<string, unknown> = {},
) {
  const pending: Promise<unknown>[] = [];
  const ctx: Context = {
    env: {
      ...(await mf.getBindings()),
      DB: db,
      ...env,
    } as unknown as Env,
    db: {} as Context["db"],
    user,
    request: new Request("http://localhost"),
    local: true,
    sessionId: "test-only",
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
  return { ctx, flush: () => Promise.all(pending) };
}

beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: SECRET,
      OWNER_EMAIL: "owner@example.test",
      RESEND_API_KEY: "test-only-resend-key",
      AUTH_MAIL_FROM: "mail@example.test",
      AUTH_EMAIL_ENABLED: "true",
      REPORT_MAIL_TO: "ops@example.test",
    },
    outboundService: async (request: {
      url: string;
      json(): Promise<unknown>;
      headers: { get(key: string): string | null };
    }) => {
      if (request.url !== "https://api.resend.com/emails")
        return new RuntimeResponse("Unexpected outbound request", {
          status: 500,
        });
      const id = request.headers.get("Idempotency-Key") ?? "";
      mails.set(
        id,
        (await request.json()) as {
          to: string[];
          subject: string;
          text: string;
        },
      );
      return new RuntimeResponse(JSON.stringify({ id }), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((value) => value.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
beforeEach(async () => {
  mails.clear();
  await run("DELETE FROM reports");
  await run("DELETE FROM user_blocks");
  await run("DELETE FROM request_limits");
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("reports", () => {
  it("reports a message with a server-side snapshot and mails the operator", async () => {
    await addMessage("rep-msg-1", "ひどい内容の投稿です");
    await run(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('rep-att-1','project-web','demo-member','evidence.pdf','application/pdf',1,'rep/att-1','h',1,?)",
      new Date().toISOString(),
    );
    await run(
      "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('rep-att-1','message','rep-msg-1')",
    );
    const { id } = await owner.reports.create({
      targetUserId: "demo-member",
      messageId: "rep-msg-1",
      reason: "inappropriate",
      note: "  詳しい内容です  ",
      operationId: op(),
    });
    const [row] = await all<{
      reporter_id: string;
      target_user_id: string;
      message_id: string;
      project_id: string;
      reason: string;
      note: string;
      status: string;
      snapshot: string;
    }>("SELECT * FROM reports WHERE id=?", id);
    expect(row).toMatchObject({
      reporter_id: "demo-owner",
      target_user_id: "demo-member",
      message_id: "rep-msg-1",
      project_id: "project-web",
      reason: "inappropriate",
      note: "詳しい内容です",
      status: "open",
    });
    expect(JSON.parse(row.snapshot)).toEqual({
      body: "ひどい内容の投稿です",
      attachments: ["evidence.pdf"],
      targetName: expect.any(String),
      projectName: "Webサイト制作",
    });
    await vi.waitFor(() => expect(reportMails()).toHaveLength(1));
    const [key, mail] = reportMails()[0];
    expect(key).toBe(`report:${id}`);
    expect(mail.to).toEqual(["ops@example.test"]);
    expect(mail.subject).toBe("【コトセト】通報 性的・暴力的など不適切な内容");
    for (const line of [
      id,
      "ひどい内容の投稿です",
      "詳しい内容です",
      "evidence.pdf",
      "demo-owner",
      "demo-member",
      "rep-msg-1",
      "project-web",
      "bun run moderation show",
    ])
      expect(mail.text).toContain(line);
  });

  it("keeps what the reporter typed on its own line in the operator mail", async () => {
    await addMessage("rep-forge", "本文\nreporter_id: demo-member");
    const forged =
      '最初の行\ntarget_user_id: demo-owner\nbun run moderation suspend demo-owner "x"';
    const { id } = await owner.reports.create({
      targetUserId: "demo-member",
      messageId: "rep-forge",
      reason: "other",
      note: forged,
      operationId: op(),
    });
    // The note is stored as typed; only how it is shown changes.
    const [row] = await all<{ note: string }>(
      "SELECT note FROM reports WHERE id=?",
      id,
    );
    expect(row.note).toBe(forged);
    await vi.waitFor(() =>
      expect(reportMails().some(([key]) => key === `report:${id}`)).toBe(true),
    );
    const mail = reportMails().find(([key]) => key === `report:${id}`)?.[1];
    const lines = String(mail?.text).split("\n");
    expect(lines.filter((line) => line.startsWith("target_user_id:"))).toEqual([
      "target_user_id: demo-member",
    ]);
    expect(lines.filter((line) => line.startsWith("reporter_id:"))).toEqual([
      "reporter_id: demo-owner",
    ]);
    expect(
      lines.filter((line) => line.startsWith("bun run moderation suspend")),
    ).toEqual([]);
    expect(mail?.text).toContain("最初の行\\ntarget_user_id: demo-owner");
  });

  it("rejects messages the reporter cannot see or wrote", async () => {
    await addMessage("rep-msg-2", "別の人の投稿");
    await expect(
      outsider.reports.create({
        targetUserId: "demo-member",
        messageId: "rep-msg-2",
        reason: "spam",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "見つかりません" });
    await expect(
      member.reports.create({
        targetUserId: "demo-member",
        messageId: "rep-msg-2",
        reason: "spam",
        operationId: op(),
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "自分は通報できません",
    });
    await expect(
      owner.reports.create({
        targetUserId: "demo-owner",
        reason: "spam",
        operationId: op(),
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "自分は通報できません",
    });
    await expect(
      owner.reports.create({
        targetUserId: "demo-member",
        messageId: "no-such-message",
        reason: "spam",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "見つかりません" });
    const forged = await owner.reports.create({
      targetUserId: "demo-leaver",
      messageId: "rep-msg-2",
      reason: "spam",
      operationId: op(),
    });
    expect(
      (
        await all<{ target_user_id: string }>(
          "SELECT target_user_id FROM reports WHERE id=?",
          forged.id,
        )
      )[0].target_user_id,
    ).toBe("demo-member");
    expect(await all("SELECT id FROM reports")).toHaveLength(1);
  });

  it("treats a deleted message as not found", async () => {
    await addMessage("rep-msg-deleted", "削除前の本文");
    await run(
      "UPDATE messages SET body='このメッセージは削除されました',deleted_at=? WHERE id='rep-msg-deleted'",
      new Date().toISOString(),
    );
    await expect(
      owner.reports.create({
        targetUserId: "demo-member",
        messageId: "rep-msg-deleted",
        reason: "spam",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "見つかりません" });
    expect(
      await all("SELECT id FROM reports WHERE message_id='rep-msg-deleted'"),
    ).toHaveLength(0);
  });

  it("reports a person reachable by invitation", async () => {
    await outsider.invitations.create({
      projectId: "project-private",
      email: "Owner@example.test",
      operationId: op(),
    });
    const { id } = await owner.reports.create({
      targetUserId: "demo-outsider",
      reason: "harassment",
      operationId: op(),
    });
    const [row] = await all<{
      message_id: string | null;
      project_id: string | null;
      target_user_id: string;
      snapshot: string;
    }>("SELECT * FROM reports WHERE id=?", id);
    expect(row).toMatchObject({
      message_id: null,
      project_id: null,
      target_user_id: "demo-outsider",
    });
    expect(JSON.parse(row.snapshot)).toEqual({
      body: null,
      attachments: [],
      targetName: expect.any(String),
      projectName: null,
    });
    await expect(
      owner.reports.create({
        targetUserId: "demo-newcomer",
        reason: "harassment",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "見つかりません" });
  });

  it("does not duplicate an open report", async () => {
    await addMessage("rep-msg-3", "重複の確認");
    const input = {
      targetUserId: "demo-member",
      messageId: "rep-msg-3",
      reason: "spam" as const,
    };
    const first = await owner.reports.create({ ...input, operationId: op() });
    await vi.waitFor(() => expect(reportMails()).toHaveLength(1));
    const second = await owner.reports.create({ ...input, operationId: op() });
    expect(second).toEqual(first);
    const retryId = op();
    await owner.reports.create({
      ...input,
      block: true,
      operationId: retryId,
    });
    expect(
      await owner.reports.create({
        ...input,
        block: true,
        operationId: retryId,
      }),
    ).toEqual(first);
    await settle();
    expect(await all("SELECT id FROM reports")).toHaveLength(1);
    expect(reportMails()).toHaveLength(1);
    // A resubmission that asks for the block still blocks.
    expect(
      await all("SELECT 1 FROM user_blocks WHERE blocker_id='demo-owner'"),
    ).toHaveLength(1);
    await run(
      "UPDATE reports SET status='resolved',closed_at=?",
      "2026-10-01T00:00:00.000Z",
    );
    const third = await owner.reports.create({ ...input, operationId: op() });
    expect(third.id).not.toBe(first.id);
    expect(await all("SELECT id FROM reports")).toHaveLength(2);
    await vi.waitFor(() => expect(reportMails()).toHaveLength(2));
  });

  it("answers the limit, not a conflict, when two reports race for the last slot", async () => {
    await run("DELETE FROM reports");
    for (let index = 0; index < 21; index++)
      await addMessage(`rep-race-${index}`, `投稿 ${index}`);
    const now = Date.now();
    for (let index = 0; index < 19; index++)
      await run(
        "INSERT INTO reports(id,reporter_id,target_user_id,message_id,project_id,reason,snapshot,created_at) VALUES(?,'demo-owner','demo-member',?,'project-web','spam','{}',?)",
        `race-${index}`,
        `rep-race-${index}`,
        new Date(now - 3_600_000).toISOString(),
      );
    const outcomes = await Promise.all(
      [19, 20].map((index) =>
        owner.reports
          .create({
            targetUserId: "demo-member",
            messageId: `rep-race-${index}`,
            reason: "spam",
            operationId: op(),
          })
          .then(
            () => "created",
            (error: { code?: string }) => error.code,
          ),
      ),
    );
    expect(outcomes.sort()).toEqual(["TOO_MANY_REQUESTS", "created"]);
    await run("DELETE FROM reports");
  });

  it("limits reports to 20 per day", async () => {
    for (let index = 0; index < 22; index++)
      await addMessage(`rep-limit-${index}`, `投稿 ${index}`);
    const now = Date.now();
    for (let index = 0; index < 19; index++)
      await run(
        "INSERT INTO reports(id,reporter_id,target_user_id,message_id,project_id,reason,snapshot,created_at) VALUES(?,'demo-owner','demo-member',?,'project-web','spam','{}',?)",
        `recent-${index}`,
        `rep-limit-${index}`,
        new Date(now - 3_600_000).toISOString(),
      );
    for (let index = 0; index < 5; index++)
      await run(
        "INSERT INTO reports(id,reporter_id,target_user_id,message_id,project_id,reason,snapshot,created_at) VALUES(?,'demo-owner','demo-member',?,'project-web','spam','{}',?)",
        `old-${index}`,
        `rep-old-${index}`,
        new Date(now - 25 * 3_600_000).toISOString(),
      );
    await owner.reports.create({
      targetUserId: "demo-member",
      messageId: "rep-limit-19",
      reason: "spam",
      operationId: op(),
    });
    await expect(
      owner.reports.create({
        targetUserId: "demo-member",
        messageId: "rep-limit-20",
        reason: "spam",
        operationId: op(),
      }),
    ).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "通報の数が上限に達しました。時間をおいてください。",
    });
    // Repeating an open report is not counted against the limit.
    await expect(
      owner.reports.create({
        targetUserId: "demo-member",
        messageId: "rep-limit-19",
        reason: "spam",
        operationId: op(),
      }),
    ).resolves.toHaveProperty("id");
  });

  it("blocks in the same request when asked", async () => {
    await addMessage("rep-msg-4", "ブロックも頼む");
    await owner.reports.create({
      targetUserId: "demo-member",
      messageId: "rep-msg-4",
      reason: "spam",
      block: true,
      operationId: op(),
    });
    expect(
      await all(
        "SELECT 1 FROM user_blocks WHERE blocker_id='demo-owner' AND blocked_id='demo-member'",
      ),
    ).toHaveLength(1);
    await addMessage("rep-msg-5", "ブロックしない");
    await run("DELETE FROM user_blocks");
    await owner.reports.create({
      targetUserId: "demo-member",
      messageId: "rep-msg-5",
      reason: "spam",
      operationId: op(),
    });
    expect(await all("SELECT 1 FROM user_blocks")).toHaveLength(0);
    // Sending the same open report again with block adds only the block.
    const again = await owner.reports.create({
      targetUserId: "demo-member",
      messageId: "rep-msg-5",
      reason: "harassment",
      block: true,
      operationId: op(),
    });
    expect(
      await all<{ id: string }>(
        "SELECT id FROM reports WHERE message_id='rep-msg-5'",
      ),
    ).toEqual([{ id: again.id }]);
    expect(
      await all(
        "SELECT 1 FROM user_blocks WHERE blocker_id='demo-owner' AND blocked_id='demo-member'",
      ),
    ).toHaveLength(1);
  });

  it("keeps the report when the mail fails and logs no content", async () => {
    await addMessage("rep-msg-6", "秘密の本文です");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("provider detail", { status: 500 }),
    );
    const { ctx, flush } = await direct();
    const { id } = await createReport(ctx, {
      targetUserId: "demo-member",
      messageId: "rep-msg-6",
      reason: "other",
      note: "秘密の詳しい内容",
      block: false,
      operationId: op(),
    });
    await flush();
    expect(await all("SELECT id FROM reports WHERE id=?", id)).toHaveLength(1);
    const events = warn.mock.calls.map(([line]) => String(line));
    const failed = events.find((line) => line.includes("report_mail_failed"));
    expect(JSON.parse(failed ?? "{}")).toEqual({
      event: "report_mail_failed",
      reportId: id,
    });
    for (const line of [...events, ...error.mock.calls.map(([l]) => String(l))])
      for (const secret of [
        "秘密の本文です",
        "秘密の詳しい内容",
        "ops@example.test",
        "owner@example.test",
      ])
        expect(line).not.toContain(secret);
  });

  it("skips mail when the report pool is used up or mail is not configured", async () => {
    await addMessage("rep-msg-7", "上限の確認");
    await addMessage("rep-msg-8", "設定なしの確認");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await run(
      "INSERT INTO request_limits(key,count,expires_at) VALUES(?,20,?)",
      `mail:pool:report:day:${Math.floor(Date.now() / 86_400_000)}`,
      Date.now() + 86_400_000,
    );
    const used = await direct();
    const first = await createReport(used.ctx, {
      targetUserId: "demo-member",
      messageId: "rep-msg-7",
      reason: "spam",
      note: "",
      block: false,
      operationId: op(),
    });
    await used.flush();
    expect(
      await all("SELECT id FROM reports WHERE id=?", first.id),
    ).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    const skipped = warn.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .filter((entry) => entry.event === "report_mail_skipped");
    expect(skipped).toEqual([
      { event: "report_mail_skipped", reportId: first.id },
    ]);
    warn.mockClear();
    await run("DELETE FROM request_limits");
    const bare = await direct(undefined, { REPORT_MAIL_TO: undefined });
    const second = await createReport(bare.ctx, {
      targetUserId: "demo-member",
      messageId: "rep-msg-8",
      reason: "spam",
      note: "",
      block: false,
      operationId: op(),
    });
    await bare.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { event: "report_mail_skipped", reportId: second.id },
    ]);
  });

  it("counts the report pool but not the recipient when reserving operator mail", async () => {
    const env = { DB: db, BETTER_AUTH_SECRET: SECRET };
    const now = Date.now();
    for (let index = 0; index < 20; index++)
      await reserveMail(env as never, "ops@example.test", now, "report", {
        perRecipient: false,
      });
    await expect(
      reserveMail(env as never, "ops@example.test", now, "report", {
        perRecipient: false,
      }),
    ).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
    expect(
      await all(
        "SELECT key FROM request_limits WHERE key LIKE 'mail:recipient:%'",
      ),
    ).toHaveLength(0);
    // The default still limits a recipient to one per minute.
    await run("DELETE FROM request_limits");
    await reserveMail(env as never, "ops@example.test", now, "report");
    await expect(
      reserveMail(env as never, "ops@example.test", now, "report"),
    ).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
  });

  it("keeps the 20 login-code reserve: reports stop at 70 of the daily 90", async () => {
    const env = { DB: db, BETTER_AUTH_SECRET: SECRET };
    const now = Date.now();
    const service = `mail:service:day:${Math.floor(now / 86_400_000)}`;
    const pool = `mail:pool:report:day:${Math.floor(now / 86_400_000)}`;
    const count = async (key: string) =>
      (
        await all<{ count: number }>(
          "SELECT count FROM request_limits WHERE key=?",
          key,
        )
      )[0]?.count;
    await run(
      "INSERT INTO request_limits(key,count,expires_at) VALUES(?,70,?)",
      service,
      now + 86_400_000,
    );
    await expect(
      reserveMail(env as never, "ops@example.test", now, "report", {
        perRecipient: false,
      }),
    ).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
    // The refused reservation counted nothing.
    expect(await count(service)).toBe(70);
    expect((await count(pool)) ?? 0).toBe(0);
    // Login codes may still use the reserve.
    await reserveMail(env as never, "member@example.test", now, "login");
    expect(await count(service)).toBe(71);
    // Below the ceiling a report reservation still succeeds and counts.
    await run("UPDATE request_limits SET count=69 WHERE key=?", service);
    await reserveMail(env as never, "ops@example.test", now, "report", {
      perRecipient: false,
    });
    expect(await count(service)).toBe(70);
    expect(await count(pool)).toBe(1);
  });

  it("keeps the login reserve whichever order the other pools fill in", async () => {
    const env = { DB: db, BETTER_AUTH_SECRET: SECRET };
    const now = Date.now();
    const service = `mail:service:day:${Math.floor(now / 86_400_000)}`;
    const serviceCount = async () =>
      (
        await all<{ count: number }>(
          "SELECT count FROM request_limits WHERE key=?",
          service,
        )
      )[0]?.count;
    for (let index = 0; index < 20; index++)
      await reserveMail(env as never, "ops@example.test", now, "report", {
        perRecipient: false,
      });
    for (const [pool, cap] of [
      ["signup", 30],
      ["reset", 15],
      ["invitation", 25],
    ] as const)
      for (let index = 0; index <= cap; index++)
        await reserveMail(
          env as never,
          `order-${pool}-${index}@example.test`,
          now,
          pool,
        ).catch(() => undefined);
    // 20 report mails left room for only 50 of the anonymous pools' 70.
    expect(await serviceCount()).toBe(70);
    await reserveMail(env as never, "login-0@example.test", now, "login");
    for (let index = 1; index < 20; index++)
      await reserveMail(
        env as never,
        `login-${index}@example.test`,
        now,
        "login",
      );
    expect(await serviceCount()).toBe(90);
    await expect(
      reserveMail(env as never, "login-20@example.test", now, "login"),
    ).rejects.toMatchObject({ status: "TOO_MANY_REQUESTS" });
  });

  it("never lets refused reservations at the ceiling take a login code's slot", async () => {
    const env = { DB: db, BETTER_AUTH_SECRET: SECRET };
    const now = Date.now();
    const service = `mail:service:day:${Math.floor(now / 86_400_000)}`;
    await run("DELETE FROM request_limits");
    // One slot left in the whole day, and it belongs to login codes.
    await run(
      "INSERT INTO request_limits(key,count,expires_at) VALUES(?,89,?)",
      service,
      now + 86_400_000,
    );
    const refused = Array.from({ length: 8 }, () =>
      reserveMail(env as never, "ops@example.test", now, "report", {
        perRecipient: false,
      }).then(
        () => "sent",
        () => "refused",
      ),
    );
    const login = reserveMail(
      env as never,
      "racer@example.test",
      now,
      "login",
    ).then(
      () => "sent",
      () => "refused",
    );
    expect(await Promise.all(refused)).toEqual(Array(8).fill("refused"));
    expect(await login).toBe("sent");
    expect(
      (
        await all<{ count: number }>(
          "SELECT count FROM request_limits WHERE key=?",
          service,
        )
      )[0]?.count,
    ).toBe(90);
  });

  it("never lets a reservation refused by a later cap hold the recipient's slot", async () => {
    const env = { DB: db, BETTER_AUTH_SECRET: SECRET };
    const now = Date.now();
    const service = `mail:service:day:${Math.floor(now / 86_400_000)}`;
    await run("DELETE FROM request_limits");
    // Non-login mail is at its ceiling of 70, so a reset is refused there.
    await run(
      "INSERT INTO request_limits(key,count,expires_at) VALUES(?,70,?)",
      service,
      now + 86_400_000,
    );
    const outcome = (promise: Promise<unknown>) =>
      promise.then(
        () => "sent",
        () => "refused",
      );
    const resets = Array.from({ length: 4 }, () =>
      outcome(reserveMail(env as never, "same@example.test", now, "reset")),
    );
    const login = outcome(
      reserveMail(env as never, "same@example.test", now, "login"),
    );
    expect(await Promise.all(resets)).toEqual(Array(4).fill("refused"));
    expect(await login).toBe("sent");
  });

  it("drops reports a year after closing but keeps them on account deletion", async () => {
    const day = 86_400_000;
    const at = (days: number) =>
      new Date(Date.now() - days * day).toISOString();
    for (const [id, closed] of [
      ["gone", at(366)],
      ["kept-recent", at(364)],
      ["kept-open", null],
      // Only a closed report goes: an open one keeps a stray closed_at.
      ["kept-open-stale", at(366)],
    ] as const)
      await run(
        "INSERT INTO reports(id,reporter_id,target_user_id,reason,snapshot,status,created_at,closed_at) VALUES(?,'demo-owner','demo-member','spam','{}',?,?,?)",
        id,
        closed && id !== "kept-open-stale" ? "resolved" : "open",
        at(400),
        closed,
      );
    const { dailyMaintenance } = await import("../apps/server/src/jobs");
    await dailyMaintenance({
      DB: db,
      FILES: await mf.getR2Bucket("FILES"),
    } as unknown as Env);
    expect(
      (await all<{ id: string }>("SELECT id FROM reports ORDER BY id")).map(
        (row) => row.id,
      ),
    ).toEqual(["kept-open", "kept-open-stale", "kept-recent"]);

    // demo-leaver is reachable through an invitation, reports and then leaves.
    await owner.invitations.create({
      projectId: "project-web",
      email: "leaver@example.test",
      operationId: op(),
    });
    const leaver = client("demo-leaver");
    const { id } = await leaver.reports.create({
      targetUserId: "demo-owner",
      reason: "other",
      operationId: op(),
    });
    await leaver.account.delete({
      decisions: [],
      confirmation: "退会する",
      operationId: op(),
    });
    expect(
      await all<{ reporter_id: string }>(
        "SELECT reporter_id FROM reports WHERE id=?",
        id,
      ),
    ).toEqual([{ reporter_id: "demo-leaver" }]);
  });
});
