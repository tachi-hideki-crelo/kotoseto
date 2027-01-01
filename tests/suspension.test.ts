import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../packages/api/src/context";
import {
  MESSAGE_DELETION_SQL,
  messageDeletionValues,
  SUSPEND_SQL,
  UNSUSPEND_SQL,
} from "../packages/api/src/message-deletion";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const op = () => crypto.randomUUID();
const SUSPENDED_MESSAGE =
  "このアカウントは利用停止中です。お問い合わせ: info@crelo.dev";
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
async function migrate(db: D1Database) {
  for (const file of (await readdir("packages/db/migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
}
const run = (target: D1Database, query: string, ...values: unknown[]) =>
  target
    .prepare(query)
    .bind(...values)
    .run();
const batch = (
  target: D1Database,
  sqls: readonly string[],
  values: unknown[][],
) =>
  target.batch(
    sqls.map((query, i) => target.prepare(query).bind(...values[i])),
  );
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
      BETTER_AUTH_SECRET: "local-only-suspension-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db);
});
afterAll(async () => {
  await mf?.dispose();
});

describe("shared message deletion statements", () => {
  it("deletes another user's message with the shared statements", async () => {
    const now = new Date().toISOString();
    await run(
      db,
      "INSERT INTO messages(id,project_id,author_id,body,mentions,created_at,updated_at) VALUES('suspend-message','project-web','demo-member','不適切な本文','[\"demo-owner\"]',?,?)",
      now,
      now,
    );
    await run(
      db,
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('suspend-attachment','project-web','demo-member','a.png','image/png',10,'objects/suspend-attachment','h1',1,?)",
      now,
    );
    await run(
      db,
      "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('suspend-attachment','message','suspend-message')",
    );
    await run(
      db,
      "INSERT INTO notifications(id,user_id,project_id,kind,message_id,title,event_key,created_at) VALUES('suspend-note','demo-owner','project-web','mention','suspend-message','通知','suspend-note',?)",
      now,
    );
    expect(MESSAGE_DELETION_SQL).toHaveLength(3);
    const values = messageDeletionValues("suspend-message", now);
    expect(values).toHaveLength(3);
    const results = await batch(db, MESSAGE_DELETION_SQL, values);
    expect(results[0].meta.changes).toBe(1);
    expect(
      await db
        .prepare(
          "SELECT body,mentions,deleted_at AS deletedAt,version FROM messages WHERE id='suspend-message'",
        )
        .first(),
    ).toEqual({
      body: "このメッセージは削除されました。",
      mentions: "[]",
      deletedAt: now,
      version: 2,
    });
    expect(
      await db
        .prepare(
          "SELECT (SELECT COUNT(*) FROM attachment_links WHERE target_id='suspend-message') AS links,(SELECT COUNT(*) FROM notifications WHERE message_id='suspend-message') AS notes",
        )
        .first(),
    ).toEqual({ links: 0, notes: 0 });
    // Already deleted: the first statement changes nothing.
    const again = await batch(db, MESSAGE_DELETION_SQL, values);
    expect(again[0].meta.changes).toBe(0);
  });
});

describe("account suspension", () => {
  it("rejects a suspended user everywhere", async () => {
    const now = Date.now();
    await run(
      db,
      "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,revoked,inviter_id,inviter_name,project_name,mail_status,created_at) VALUES('suspend-inv','project-web','x@example.test','hash-suspend-inv',?,0,'demo-member','','','sent',?)",
      new Date(now + 86_400_000).toISOString(),
      new Date(now).toISOString(),
    );
    await run(
      db,
      "INSERT INTO session(id,expires_at,token,created_at,updated_at,user_id,email_confirmed) VALUES('suspend-session',?,?,?,?,'demo-member',1)",
      now + 60_000,
      op(),
      now,
      now,
    );
    const { authorizedSyncConnections } = await import(
      "../apps/server/src/security"
    );
    const connections = [
      {
        userId: "demo-member",
        sessionId: "suspend-session",
        projectId: "project-web",
      },
    ];
    const production = { DB: db, APP_ENV: "production" } as Env;
    const development = { DB: db, APP_ENV: "development" } as Env;
    // The local dev session switcher connects with sessionId 'local'.
    const local = [{ ...connections[0], sessionId: "local" }];
    expect((await client("demo-member").snapshot()).workspace?.id).toBe(
      "workspace-main",
    );
    expect(await authorizedSyncConnections(production, connections)).toEqual(
      new Set([0]),
    );
    expect(await authorizedSyncConnections(development, local)).toEqual(
      new Set([0]),
    );

    expect(SUSPEND_SQL.length).toBe(4);
    await batch(db, SUSPEND_SQL, [
      [now, "demo-member"],
      ["demo-member"],
      ["demo-member"],
      ["demo-member"],
    ]);
    await expect(client("demo-member").snapshot()).rejects.toMatchObject({
      status: 401,
    });
    expect(await authorizedSyncConnections(production, connections)).toEqual(
      new Set(),
    );
    expect(await authorizedSyncConnections(development, local)).toEqual(
      new Set(),
    );
    expect(
      await db
        .prepare(
          "SELECT revoked,(SELECT suspended_at FROM user WHERE id='demo-member') AS suspendedAt,(SELECT COUNT(*) FROM session WHERE user_id='demo-member') AS sessions FROM invitations WHERE id='suspend-inv'",
        )
        .first(),
    ).toEqual({ revoked: 1, suspendedAt: now, sessions: 0 });
    // Other users are untouched.
    expect((await client("demo-owner").snapshot()).workspace?.id).toBe(
      "workspace-main",
    );

    await batch(
      db,
      UNSUSPEND_SQL,
      UNSUSPEND_SQL.map(() => ["demo-member"]),
    );
    expect((await client("demo-member").snapshot()).workspace?.id).toBe(
      "workspace-main",
    );
    expect(
      await db
        .prepare("SELECT suspended_at AS s FROM user WHERE id='demo-member'")
        .first(),
    ).toEqual({ s: null });
  });
  it("does not suspend a deleted account", async () => {
    await run(db, "UPDATE user SET deleted_at=? WHERE id='demo-leaver'", 1);
    try {
      await batch(db, SUSPEND_SQL, [
        [5, "demo-leaver"],
        ["demo-leaver"],
        ["demo-leaver"],
        ["demo-leaver"],
      ]);
      expect(
        await db
          .prepare("SELECT suspended_at AS s FROM user WHERE id='demo-leaver'")
          .first(),
      ).toEqual({ s: null });
    } finally {
      await run(db, "UPDATE user SET deleted_at=NULL WHERE id='demo-leaver'");
    }
  });
  it("drops a session that slipped in during the suspension when it is lifted", async () => {
    const unsuspend = (id: string) =>
      batch(
        db,
        UNSUSPEND_SQL,
        UNSUSPEND_SQL.map(() => [id]),
      );
    const session = (id: string, user: string) =>
      run(
        db,
        "INSERT INTO session(id,token,user_id,created_at,updated_at,expires_at) VALUES(?,?,?,?,?,?)",
        id,
        `${id}-token`,
        user,
        Date.now(),
        Date.now(),
        Date.now() + 86_400_000,
      );
    await batch(db, SUSPEND_SQL, [
      [7, "demo-outsider"],
      ["demo-outsider"],
      ["demo-outsider"],
      ["demo-outsider"],
    ]);
    // A sign-in that passed the check just before the suspension landed.
    await session("race-session", "demo-outsider");
    await session("owner-session", "demo-owner");
    // Lifting a suspension that is not there touches nothing.
    await unsuspend("demo-owner");
    await unsuspend("demo-outsider");
    expect(
      await db
        .prepare(
          "SELECT (SELECT suspended_at FROM user WHERE id='demo-outsider') AS s,(SELECT COUNT(*) FROM session WHERE id='race-session') AS race,(SELECT COUNT(*) FROM session WHERE id='owner-session') AS owner",
        )
        .first(),
    ).toEqual({ s: null, race: 0, owner: 1 });
    await run(db, "DELETE FROM session WHERE id='owner-session'");
  });
});

describe("suspension with a real session", () => {
  const origin = "https://taskroom.example.test";
  const mail = new Map<string, string>();
  let real: Miniflare,
    realDb: D1Database,
    requestNumber = 0;
  async function request(path: string, body?: unknown, cookie = "") {
    return real.dispatchFetch(`${origin}/api${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "CF-Connecting-IP": `192.0.2.${(++requestNumber % 250) + 1}`,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
  }
  async function signUp(email: string) {
    const response = await request("/auth/sign-up/email", {
      name: "停止テスト",
      email,
      password: "test-only-password-42",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const { user } = (await response.json()) as { user: { id: string } };
    expect((await request("/auth/confirmation/send", {}, cookie)).status).toBe(
      200,
    );
    const code = mail.get(email)?.match(/確認コードは (\d{6})/)?.[1];
    expect(
      (await request("/auth/confirmation/verify", { code }, cookie)).status,
    ).toBe(200);
    return { cookie, id: user.id };
  }
  beforeAll(async () => {
    real = new Miniflare({
      modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
      compatibilityDate: "2026-07-30",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      r2Buckets: ["FILES", "BACKUPS"],
      durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
      bindings: {
        APP_ENV: "production",
        APP_ORIGIN: origin,
        BETTER_AUTH_SECRET: "test-only-auth-secret-not-used-in-any-deployment",
        OWNER_EMAIL: "owner@example.test",
        RESEND_API_KEY: "test-only-mail-key",
        AUTH_MAIL_FROM: "auth@example.test",
        AUTH_EMAIL_ENABLED: "true",
      },
      outboundService: async (request: {
        url: string;
        json(): Promise<unknown>;
      }) => {
        if (request.url === "https://api.resend.com/emails") {
          const data = (await request.json()) as { to: string[]; text: string };
          mail.set(data.to[0], data.text);
          return new RuntimeResponse(
            JSON.stringify({ id: crypto.randomUUID() }),
            { headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error("Unexpected external request");
      },
    });
    realDb = (await real.getD1Database("DB")) as unknown as D1Database;
    await migrate(realDb);
  });
  afterAll(async () => {
    await real?.dispose();
  });
  it("refuses to create a session for a suspended user", async () => {
    const email = "suspended@example.test";
    const { cookie, id } = await signUp(email);
    expect((await request("/rpc/snapshot", { json: {} }, cookie)).status).toBe(
      200,
    );
    // Suspending without removing the session still blocks the old cookie.
    await run(
      realDb,
      "UPDATE user SET suspended_at=? WHERE id=?",
      Date.now(),
      id,
    );
    expect((await request("/rpc/snapshot", { json: {} }, cookie)).status).toBe(
      401,
    );
    await batch(realDb, SUSPEND_SQL, [[Date.now(), id], [id], [id], [id]]);
    const sessions = () =>
      realDb
        .prepare("SELECT COUNT(*) AS n FROM session WHERE user_id=?")
        .bind(id)
        .first<{ n: number }>();
    expect(await sessions()).toEqual({ n: 0 });
    const login = await request("/auth/sign-in/email", {
      email,
      password: "test-only-password-42",
    });
    expect(login.status).toBe(403);
    expect(await login.json()).toMatchObject({
      code: "ACCOUNT_SUSPENDED",
      message: SUSPENDED_MESSAGE,
    });
    expect(await sessions()).toEqual({ n: 0 });

    await batch(
      realDb,
      UNSUSPEND_SQL,
      UNSUSPEND_SQL.map(() => [id]),
    );
    const again = await request("/auth/sign-in/email", {
      email,
      password: "test-only-password-42",
    });
    expect(again.status).toBe(200);
    expect(await sessions()).toEqual({ n: 1 });
  });
  it("refuses the login confirmation for a session left behind by a suspension", async () => {
    const email = "suspended-confirm@example.test";
    const { cookie, id } = await signUp(email);
    mail.delete(email);
    // A session that slipped in around the suspension.
    await run(
      realDb,
      "UPDATE user SET suspended_at=? WHERE id=?",
      Date.now(),
      id,
    );
    for (const [path, body] of [
      ["/auth/confirmation/status", undefined],
      ["/auth/confirmation/send", {}],
      ["/auth/confirmation/verify", { code: "123456" }],
    ] as const) {
      const response = await request(path, body, cookie);
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
      expect(((await response.json()) as { message: string }).message).toBe(
        SUSPENDED_MESSAGE,
      );
    }
    expect(mail.has(email)).toBe(false);
  });
});
