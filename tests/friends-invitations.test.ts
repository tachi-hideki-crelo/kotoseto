import { createHash, createHmac } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Context, Env } from "../packages/api/src/context";
import { addFriend } from "../packages/api/src/friends";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { uniqueFriendCandidates } from "../packages/shared/src/friends";

let mf: Miniflare, db: D1Database;
const op = () => crypto.randomUUID();
const mails = new Map<
  string,
  { to: string[]; subject: string; text: string }
>();
let deliveries = 0,
  failMail = false,
  redirectMail = false,
  uncertainMail = false;
function client(
  user = "demo-owner",
  origin = "http://localhost",
): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: `${origin}/api/rpc`,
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
async function freshProject() {
  return (
    await owner.projects.create({
      workspaceId: "workspace-main",
      name: "招待メールの検証",
      color: "#6686b0",
      operationId: op(),
    })
  ).id;
}
async function clearLimits() {
  await db.prepare("DELETE FROM request_limits").run();
}
async function mailRetry(id: string) {
  await db
    .prepare("UPDATE invitations SET mail_attempted_at=? WHERE id=?")
    .bind(new Date(Date.now() - 61000).toISOString(), id)
    .run();
  await clearLimits();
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
      BETTER_AUTH_SECRET: "local-only-friend-test-secret-not-a-production-key",
      OWNER_EMAIL: "owner@example.test",
      RESEND_API_KEY: "test-only-resend-key",
      AUTH_MAIL_FROM: "mail@example.test",
      AUTH_EMAIL_ENABLED: "true",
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
      deliveries++;
      const data = (await request.json()) as {
        to: string[];
        subject: string;
        text: string;
      };
      const id = request.headers.get("Idempotency-Key") ?? "";
      if (redirectMail)
        return new RuntimeResponse(null, {
          status: 307,
          headers: { Location: "https://untrusted.example.test/mail" },
        });
      if (failMail)
        return new RuntimeResponse("private provider response", {
          status: 503,
        });
      mails.set(id, data);
      if (uncertainMail) throw new Error("Mock delivery acknowledgement lost");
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
  failMail = false;
  redirectMail = false;
  uncertainMail = false;
  await clearLimits();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("personal friends and invitation delivery", () => {
  it("reports owned member friendships beyond the first page without exposing another account's status", async () => {
    await owner.friends.add({
      projectId: "project-web",
      userId: "demo-member",
      operationId: op(),
    });
    const saved = (await owner.friends.list({})).friends.find(
      (friend) => friend.userId === "demo-member",
    );
    if (!saved) throw new Error("Expected member friend");
    await db.batch(
      Array.from({ length: 51 }, (_, i) =>
        db
          .prepare(
            "INSERT INTO friends(id,user_id,email,created_at) VALUES(?,'demo-owner',?,'2030-01-01T00:00:00.000Z')",
          )
          .bind(`badge-case-${i}`, `badge-case-${i}@example.test`),
      ),
    );
    expect(
      (await owner.friends.list({})).friends.some(
        (friend) => friend.userId === "demo-member",
      ),
    ).toBe(false);
    expect((await owner.snapshot()).friendUserIds).toContain("demo-member");
    expect((await member.snapshot()).friendUserIds).not.toContain("demo-owner");
    await owner.friends.remove({ id: saved.id, operationId: op() });
    expect((await owner.snapshot()).friendUserIds).not.toContain("demo-member");
    await db.prepare("DELETE FROM friends WHERE id LIKE 'badge-case-%'").run();
  });
  it("upserts one contact for separate manual attempts and permits a deliberate re-add after removal", async () => {
    const email = `upsert-${op()}@example.test`,
      invite = await owner.invitations.create({
        projectId: await freshProject(),
        email,
        operationId: op(),
      });
    await Promise.all([
      owner.friends.add({ invitationId: invite.id, operationId: op() }),
      owner.friends.add({ invitationId: invite.id, operationId: op() }),
    ]);
    const first = (await owner.friends.list({})).friends.filter(
      (friend) => friend.email === email,
    );
    expect(first).toHaveLength(1);
    await owner.friends.remove({ id: first[0].id, operationId: op() });
    await owner.friends.add({ invitationId: invite.id, operationId: op() });
    const second = (await owner.friends.list({})).friends.find(
      (friend) => friend.email === email,
    );
    if (!second) throw new Error("Expected re-added friend");
    expect(second.id).not.toBe(first[0].id);
    await owner.friends.add({ invitationId: invite.id, operationId: op() });
    expect(
      (await owner.friends.list({})).friends
        .filter((friend) => friend.email === email)
        .map((friend) => friend.id),
    ).toEqual([second.id]);
    await owner.friends.remove({ id: second.id, operationId: op() });
  });
  it("validates a selected friend by its ID only within the owner's list", async () => {
    const email = `selected-${op()}@example.test`,
      invite = await owner.invitations.create({
        projectId: await freshProject(),
        email,
        operationId: op(),
      });
    await owner.friends.add({ invitationId: invite.id, operationId: op() });
    const friend = (await owner.friends.list({})).friends.find(
      (friend) => friend.email === email,
    );
    if (!friend) throw new Error("Expected saved friend");
    expect((await owner.friends.get({ id: friend.id })).friend).toEqual(friend);
    expect((await member.friends.get({ id: friend.id })).friend).toBeNull();
    expect((await outsider.friends.get({ id: friend.id })).friend).toBeNull();
    expect((await owner.friends.get({ id: op() })).friend).toBeNull();
    await expect(
      owner.friends.get({ id: friend.id, userId: "demo-owner" } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await owner.friends.remove({ id: friend.id, operationId: op() });
    expect((await owner.friends.get({ id: friend.id })).friend).toBeNull();
  });
  it("binds an account that accepts between contact lookup and insertion", async () => {
    const projectId = await freshProject();
    const invite = await owner.invitations.create({
      projectId,
      email: "member@example.test",
      operationId: op(),
    });
    const wrapped = new Proxy(db, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            await member.invitations.acceptReceived({
              id: invite.id,
              operationId: op(),
            });
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const env = { ...(await mf.getBindings()), DB: wrapped } as unknown as Env;
    await addFriend(
      {
        env,
        db: {} as Context["db"],
        user: {
          id: "demo-owner",
          email: "owner@example.test",
          name: "テスト管理者",
          image: null,
        },
        request: new Request("http://localhost"),
        local: true,
        sessionId: "test-only",
        waitUntil: () => {},
      },
      { invitationId: invite.id, operationId: op() },
    );
    const contact = (await owner.friends.list({})).friends.find(
      (friend) => friend.email === "member@example.test",
    );
    expect(contact?.userId).toBe("demo-member");
    await owner.friends.remove({ id: contact?.id ?? "", operationId: op() });
  });
  it("rejects a changed retry token without delivering a different idempotent payload and allows a fresh invitation", async () => {
    failMail = true;
    const projectId = await freshProject(),
      email = `rotated-${op()}@example.test`;
    const invite = await owner.invitations.create({
      projectId,
      email,
      operationId: op(),
    });
    await db
      .prepare("UPDATE invitations SET token_hash=? WHERE id=?")
      .bind(
        createHash("sha256").update("previous-test-only-token").digest("hex"),
        invite.id,
      )
      .run();
    await mailRetry(invite.id);
    failMail = false;
    const before = deliveries;
    expect(await owner.invitations.resend({ id: invite.id })).toMatchObject({
      mailStatus: "failed",
      mailRetryable: false,
    });
    expect(deliveries).toBe(before);
    const replacement = await owner.invitations.create({
      projectId,
      email,
      operationId: op(),
    });
    expect(replacement.id).not.toBe(invite.id);
    expect(replacement.mailStatus).toBe("sent");
  });
  it("keeps the newest invitation candidate and binds the contact to the accepted account", async () => {
    const projectId = await freshProject();
    const old = await owner.invitations.create({
      projectId,
      email: "member@example.test",
      operationId: op(),
    });
    await db
      .prepare(
        "UPDATE invitations SET created_at='2020-01-01T00:00:00.000Z',expires_at='2020-01-02T00:00:00.000Z' WHERE id=?",
      )
      .bind(old.id)
      .run();
    await clearLimits();
    const recent = await owner.invitations.create({
      projectId,
      email: "member@example.test",
      operationId: op(),
    });
    await member.invitations.acceptReceived({
      id: recent.id,
      operationId: op(),
    });
    const unaccepted = await owner.invitations.create({
      projectId: await freshProject(),
      email: "member@example.test",
      operationId: op(),
    });
    await db
      .prepare("UPDATE invitations SET created_at=? WHERE id=?")
      .bind(new Date(Date.now() + 60000).toISOString(), unaccepted.id)
      .run();
    const candidates = uniqueFriendCandidates(
      (await owner.friends.candidates({})).candidates,
    );
    const selected = candidates.find(
      (candidate) => candidate.email === "member@example.test",
    );
    expect(selected).toMatchObject({
      source: { invitationId: recent.id },
      name: "佐藤 美咲",
    });
    if (!selected) throw new Error("Expected latest candidate");
    await owner.friends.add({ ...selected.source, operationId: op() });
    const contact = (await owner.friends.list({})).friends.find(
      (friend) => friend.email === "member@example.test",
    );
    expect(contact).toMatchObject({ name: "佐藤 美咲", userId: "demo-member" });
    await owner.friends.remove({ id: contact?.id ?? "", operationId: op() });
  });
  it("accepts an addressed invitation by ID after the token signing secret has changed", async () => {
    const projectId = await freshProject();
    const invite = await owner.invitations.create({
      projectId,
      email: "member@example.test",
      operationId: op(),
    });
    const previousToken = `${invite.id}.${createHmac("sha256", "previous-test-only-signing-secret").update(`invitation:${invite.id}`).digest("hex")}`;
    await db
      .prepare("UPDATE invitations SET token_hash=? WHERE id=?")
      .bind(createHash("sha256").update(previousToken).digest("hex"), invite.id)
      .run();
    await expect(
      owner.invitations.acceptReceived({ id: invite.id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const accepted = await member.invitations.acceptReceived({
      id: invite.id,
      operationId: op(),
    });
    expect(accepted.projectId).toBe(projectId);
    expect(accepted.friendCandidate?.email).toBe("owner@example.test");
  });
  it("keeps profile avatars private unless a shared project, addressed invitation or saved friend authorizes access", async () => {
    const id = op(),
      png = Uint8Array.from(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
          "base64",
        ),
      );
    const uploaded = await mf.dispatchFetch(
      "http://localhost/api/profile/avatar",
      {
        method: "POST",
        headers: {
          Cookie: "taskroom_dev=demo-outsider",
          "Content-Type": "image/png",
          "X-Upload-Id": id,
        },
        body: png,
      },
    );
    expect(uploaded.status).toBe(200);
    await outsider.profile.save({
      name: null,
      avatarId: id,
      version: (await outsider.profile.get()).version,
      operationId: op(),
    });
    const get = (user: string) =>
      mf.dispatchFetch(`http://localhost/api/profile/avatars/${id}`, {
        headers: { Cookie: `taskroom_dev=${user}` },
      });
    expect((await get("demo-owner")).status).toBe(404);
    const projectId = (
      await outsider.projects.create({
        workspaceId: "workspace-private",
        name: "アバター権限の検証",
        color: "#6686b0",
        operationId: op(),
      })
    ).id;
    const invite = await outsider.invitations.create({
      projectId,
      email: "owner@example.test",
      operationId: op(),
    });
    expect((await get("demo-owner")).status).toBe(200);
    expect((await get("demo-member")).status).toBe(404);
    await owner.invitations.acceptReceived({
      id: invite.id,
      operationId: op(),
    });
    await owner.friends.add({ invitationId: invite.id, operationId: op() });
    await owner.projects.leave({ projectId, operationId: op() });
    const visible = await get("demo-owner");
    expect(visible.status).toBe(200);
    expect(visible.headers.get("Cache-Control")).toBe("private, no-store");
    const contact = (await owner.friends.list({})).friends.find(
      (friend) => friend.userId === "demo-outsider",
    );
    await owner.friends.remove({ id: contact?.id ?? "", operationId: op() });
    expect((await get("demo-owner")).status).toBe(404);
    await outsider.profile.save({
      name: null,
      avatarId: null,
      version: (await outsider.profile.get()).version,
      operationId: op(),
    });
  });
  it("paginates large invitation histories and only returns account-owned candidate sources", async () => {
    const projectId = await freshProject();
    for (let index = 0; index < 55; index++)
      await db
        .prepare(
          "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,created_at,inviter_id) VALUES(?,?,?,?,?,?,'demo-owner')",
        )
        .bind(
          `history-${index}`,
          projectId,
          `history-${index}@example.test`,
          `hash-${index}`,
          "2027-01-01T00:00:00.000Z",
          new Date(Date.UTC(2030, 0, 1, 0, 0, index)).toISOString(),
        )
        .run();
    const first = await owner.friends.candidates({});
    expect(first.candidates).toHaveLength(50);
    const next = await owner.friends.candidates({
      cursor: first.nextCursor ?? undefined,
    });
    expect(
      next.candidates.filter((candidate) =>
        candidate.email.startsWith("history-"),
      ),
    ).toHaveLength(5);
    expect(
      new Set(
        [...first.candidates, ...next.candidates].map((candidate) =>
          JSON.stringify(candidate.source),
        ),
      ).size,
    ).toBe(first.candidates.length + next.candidates.length);
    expect(
      (await member.friends.candidates({})).candidates.some((candidate) =>
        candidate.email.startsWith("history-"),
      ),
    ).toBe(false);
    await db
      .prepare("DELETE FROM invitations WHERE project_id=?")
      .bind(projectId)
      .run();
  });
  it("retries an uncertain provider acknowledgement with the same email body and provider key", async () => {
    uncertainMail = true;
    const before = mails.size;
    const invite = await owner.invitations.create({
      projectId: await freshProject(),
      email: `uncertain-${op()}@example.test`,
      operationId: op(),
    });
    expect(invite.mailStatus).toBe("failed");
    const first = mails.get(`invitation-${invite.id}`);
    await mailRetry(invite.id);
    uncertainMail = false;
    expect((await owner.invitations.resend({ id: invite.id })).mailStatus).toBe(
      "sent",
    );
    expect(mails.get(`invitation-${invite.id}`)).toEqual(first);
    expect(mails.size - before).toBe(1);
  });
  it("reserves the last available shared mail slot atomically under concurrent sends", async () => {
    // Invitations stop at 70 of the shared 90 (the rest is the login reserve),
    // so 69 leaves exactly one slot for them.
    const key = `mail:service:day:${Math.floor(Date.now() / 86400000)}`;
    await db
      .prepare(
        "INSERT INTO request_limits(key,count,expires_at) VALUES(?,69,?)",
      )
      .bind(key, Date.now() + 86400000)
      .run();
    const projectId = await freshProject(),
      before = deliveries;
    const results = await Promise.all(
      ["one", "two"].map((label) =>
        owner.invitations.create({
          projectId,
          email: `last-${label}-${op()}@example.test`,
          operationId: op(),
        }),
      ),
    );
    expect(
      results.filter((result) => result.mailStatus === "sent"),
    ).toHaveLength(1);
    expect(deliveries - before).toBe(1);
  });
  it("prevents unlimited invitation mail from one account and rejects malformed invitation input", async () => {
    const key = `invitation:sender:demo-owner:hour:${Math.floor(Date.now() / 3600000)}`;
    await db
      .prepare(
        "INSERT INTO request_limits(key,count,expires_at) VALUES(?,10,?)",
      )
      .bind(key, Date.now() + 3600000)
      .run();
    const projectId = await freshProject(),
      before = deliveries;
    expect(
      (
        await owner.invitations.create({
          projectId,
          email: `limited-${op()}@example.test`,
          operationId: op(),
        })
      ).mailStatus,
    ).toBe("failed");
    expect(deliveries).toBe(before);
    await expect(
      owner.invitations.create({
        projectId,
        email: "invalid\r\nBcc:recipient@example.test",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      owner.invitations.create({
        projectId,
        email: "member@example.test",
        friendId: "forged",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      owner.invitations.create({
        projectId,
        email: `${"x".repeat(255)}@example.test`,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("caps private contacts at 1000 while allowing idempotent addition of a saved contact", async () => {
    await db
      .prepare(
        "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<1000) INSERT INTO friends(id,user_id,email,created_at) SELECT 'limit-'||n,'demo-member','limit-'||n||'@example.test','2026-01-01T00:00:00.000Z' FROM seq",
      )
      .run();
    await expect(
      member.friends.add({
        projectId: "project-web",
        userId: "demo-owner",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await db
      .prepare(
        "UPDATE friends SET email='owner@example.test',contact_user_id='demo-owner' WHERE id='limit-1'",
      )
      .run();
    await member.friends.add({
      projectId: "project-web",
      userId: "demo-owner",
      operationId: op(),
    });
    expect(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS count FROM friends WHERE user_id='demo-member'",
          )
          .first<{ count: number }>()
      )?.count,
    ).toBe(1000);
    await db.prepare("DELETE FROM friends WHERE user_id='demo-member'").run();
  });
  it("saves a shared member once, keeps the reverse list private, and preserves projects on removal", async () => {
    const input = {
      projectId: "project-web",
      userId: "demo-member",
      operationId: op(),
    };
    await owner.friends.add(input);
    await owner.friends.add(input);
    await owner.friends.add({ ...input, operationId: op() });
    const saved = (await owner.friends.list({})).friends.filter(
      (f) => f.userId === "demo-member",
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      name: "佐藤 美咲",
      email: "member@example.test",
    });
    expect((await member.friends.list({})).friends).toHaveLength(0);
    await expect(
      outsider.friends.remove({ id: saved[0].id, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const remove = { id: saved[0].id, operationId: op() };
    await owner.friends.remove(remove);
    await owner.friends.remove(remove);
    expect(
      (await owner.snapshot()).projects.some((p) => p.id === "project-web"),
    ).toBe(true);
  });
  it("rejects self, unrelated users, forged owners and mixed input sources", async () => {
    await expect(
      owner.friends.add({
        projectId: "project-web",
        userId: "demo-owner",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      owner.friends.add({
        projectId: "project-private",
        userId: "demo-outsider",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      owner.friends.add({
        projectId: "project-web",
        userId: "demo-outsider",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      owner.friends.add({
        projectId: "project-web",
        userId: "demo-member",
        ownerId: "demo-outsider",
        operationId: op(),
      } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      owner.friends.add({
        invitationId: "unknown",
        projectId: "project-web",
        userId: "demo-member",
        operationId: op(),
      } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("sends plain-text mail to the entered address with a seven-day link and stable replay", async () => {
    const projectId = await freshProject(),
      operationId = op(),
      before = deliveries;
    const fields = { projectId, email: "Member@example.test", operationId };
    const invite = await owner.invitations.create(fields);
    expect(invite.mailStatus).toBe("sent");
    expect(invite.friendCandidate).toMatchObject({
      email: "member@example.test",
      name: "member@example.test",
      image: null,
    });
    const mail = mails.get(`invitation-${invite.id}`);
    expect(mail?.to).toEqual(["member@example.test"]);
    expect(mail?.text).toContain(invite.url);
    expect(mail?.text).toContain("招待メールの検証");
    // Links are not bound to the recipient address; the mail must say so.
    expect(mail?.text).toContain(
      "リンクは、最初に開いてログインした1人が1回だけ使えます。",
    );
    expect(mail?.text).not.toContain("このメールアドレスで");
    expect(Date.parse(invite.expiresAt) - Date.now()).toBeGreaterThan(
      6.9 * 86400000,
    );
    const retried = await owner.invitations.create(fields);
    expect(retried.id).toBe(invite.id);
    expect(deliveries - before).toBe(1);
  });
  it("keeps unregistered recipients as private email contacts and never exposes arbitrary profiles", async () => {
    const email = `new-${op()}@example.test`,
      projectId = await freshProject();
    const invite = await owner.invitations.create({
      projectId,
      email,
      operationId: op(),
    });
    await owner.friends.add({ invitationId: invite.id, operationId: op() });
    const saved = (await owner.friends.list({})).friends.find(
      (friend) => friend.email === email,
    );
    expect(saved).toMatchObject({
      email,
      name: email,
      userId: null,
      image: null,
    });
    await expect(
      member.friends.add({ invitationId: invite.id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (await member.friends.candidates({})).candidates.some(
        (c) => c.email === email,
      ),
    ).toBe(false);
  });
  it("receives only its own invitations, rejects another account and expired links, and prompts for the inviter after joining", async () => {
    const projectId = await freshProject(),
      invite = await owner.invitations.create({
        projectId,
        email: "member@example.test",
        operationId: op(),
      });
    expect(
      (await member.invitations.received({})).invitations.some(
        (i) => i.id === invite.id,
      ),
    ).toBe(true);
    expect(
      (await outsider.invitations.received({})).invitations.some(
        (i) => i.id === invite.id,
      ),
    ).toBe(false);
    await expect(
      outsider.invitations.acceptReceived({ id: invite.id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      member.friends.add({ invitationId: invite.id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const result = await member.invitations.acceptReceived({
      id: invite.id,
      operationId: op(),
    });
    expect(result).toMatchObject({
      projectId,
      friendCandidate: {
        email: "owner@example.test",
        name: "立 秀樹",
        source: { invitationId: invite.id },
      },
    });
    await member.friends.add({ invitationId: invite.id, operationId: op() });
    expect(
      (await member.friends.list({})).friends.some(
        (friend) => friend.userId === "demo-owner",
      ),
    ).toBe(true);
    await clearLimits();
    const expired = await owner.invitations.create({
      projectId: await freshProject(),
      email: "member@example.test",
      operationId: op(),
    });
    await db
      .prepare(
        "UPDATE invitations SET expires_at='2020-01-01T00:00:00.000Z' WHERE id=?",
      )
      .bind(expired.id)
      .run();
    await expect(
      member.invitations.acceptReceived({ id: expired.id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("links a saved invited contact after acceptance and can invite from the personal list to another project", async () => {
    const projectId = await freshProject(),
      invite = await owner.invitations.create({
        projectId,
        email: "member@example.test",
        operationId: op(),
      });
    await owner.friends.add({ invitationId: invite.id, operationId: op() });
    await member.invitations.acceptReceived({
      id: invite.id,
      operationId: op(),
    });
    const friend = (await owner.friends.list({})).friends.find(
      (friend) => friend.userId === "demo-member",
    );
    expect(friend?.name).toBe("佐藤 美咲");
    await clearLimits();
    const next = await owner.invitations.create({
      projectId: await freshProject(),
      friendId: friend?.id,
      operationId: op(),
    });
    expect(next.mailStatus).toBe("sent");
    expect(mails.get(`invitation-${next.id}`)?.to).toEqual([
      "member@example.test",
    ]);
    expect(next.friendCandidate.isFriend).toBe(true);
    await expect(
      outsider.invitations.create({
        projectId: "project-private",
        friendId: friend?.id,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("requires project admin for both invitation and retry, including after removal", async () => {
    const projectId = await freshProject();
    await expect(
      member.invitations.create({
        projectId,
        email: "outsider@example.test",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    failMail = true;
    const invite = await owner.invitations.create({
      projectId,
      email: "member@example.test",
      operationId: op(),
    });
    await expect(
      member.invitations.resend({ id: invite.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db
      .prepare(
        "DELETE FROM project_members WHERE project_id=? AND user_id='demo-owner'",
      )
      .bind(projectId)
      .run();
    await expect(
      owner.invitations.resend({ id: invite.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("reports mail failure, preserves the invitation, throttles retry, and reuses the provider key after recovery", async () => {
    failMail = true;
    const invite = await owner.invitations.create({
      projectId: await freshProject(),
      email: "member@example.test",
      operationId: op(),
    });
    expect(invite.mailStatus).toBe("failed");
    expect(invite.mailError).not.toContain("private provider response");
    const before = deliveries;
    await owner.invitations.resend({ id: invite.id });
    expect(deliveries).toBe(before);
    await mailRetry(invite.id);
    failMail = false;
    const recovered = await owner.invitations.resend({ id: invite.id });
    expect(recovered.mailStatus).toBe("sent");
    expect(mails.has(`invitation-${invite.id}`)).toBe(true);
    const after = deliveries;
    await owner.invitations.resend({ id: invite.id });
    expect(deliveries).toBe(after);
  });
  it("refuses provider redirects and limits retries after the provider's 24-hour idempotency period", async () => {
    redirectMail = true;
    const invite = await owner.invitations.create({
      projectId: await freshProject(),
      email: "member@example.test",
      operationId: op(),
    });
    expect(invite.mailStatus).toBe("failed");
    await db
      .prepare(
        "UPDATE invitations SET created_at=?,mail_attempted_at=NULL WHERE id=?",
      )
      .bind(new Date(Date.now() - 86400001).toISOString(), invite.id)
      .run();
    const before = deliveries;
    expect((await owner.invitations.resend({ id: invite.id })).mailStatus).toBe(
      "failed",
    );
    expect(deliveries).toBe(before);
  });
  it("does not re-deliver simultaneous creates with the same operation ID", async () => {
    const input = {
        projectId: await freshProject(),
        email: `concurrent-${op()}@example.test`,
        operationId: op(),
      },
      before = deliveries;
    const results = await Promise.all([
      owner.invitations.create(input),
      owner.invitations.create(input),
    ]);
    expect(results[0].id).toBe(results[1].id);
    expect(deliveries - before).toBe(1);
    expect(
      (
        await db
          .prepare("SELECT COUNT(*) AS count FROM invitations WHERE id=?")
          .bind(results[0].id)
          .first<{ count: number }>()
      )?.count,
    ).toBe(1);
  });
  it("enforces mail service quotas before sending and accepts SQL/XSS-looking names only as text", async () => {
    const projectId = (
      await owner.projects.create({
        workspaceId: "workspace-main",
        name: "<img src=x onerror=alert(1)>'); DROP TABLE friends;",
        color: "#6686b0",
        operationId: op(),
      })
    ).id;
    const key = `mail:service:day:${Math.floor(Date.now() / 86400000)}`;
    await db
      .prepare(
        "INSERT INTO request_limits(key,count,expires_at) VALUES(?,90,?)",
      )
      .bind(key, Date.now() + 86400000)
      .run();
    const before = deliveries;
    const blocked = await owner.invitations.create({
      projectId,
      email: "member@example.test",
      operationId: op(),
    });
    expect(blocked.mailStatus).toBe("failed");
    expect(deliveries).toBe(before);
    await clearLimits();
    const allowed = await owner.invitations.create({
      projectId,
      email: `text-${op()}@example.test`,
      operationId: op(),
    });
    expect(mails.get(`invitation-${allowed.id}`)?.text).toContain(
      "DROP TABLE friends",
    );
    expect((await owner.friends.list({})).friends).toBeDefined();
  });
  it("returns cursor pages without overlap and applies a bound to the personal list", async () => {
    for (let i = 0; i < 55; i++)
      await db
        .prepare(
          "INSERT INTO friends(id,user_id,email,created_at) VALUES(?,'demo-outsider',?,?)",
        )
        .bind(
          `fixture-friend-${i.toString().padStart(3, "0")}`,
          `fixture-${i}@example.test`,
          new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
        )
        .run();
    const first = await outsider.friends.list({});
    expect(first.friends).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const second = await outsider.friends.list({
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.friends).toHaveLength(5);
    expect(
      new Set([...first.friends, ...second.friends].map((f) => f.id)).size,
    ).toBe(55);
  });
  it("denies unauthenticated requests, production dev-cookie bypasses and cross-origin writes", async () => {
    await expect(client("logged-out").friends.list({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      client("demo-owner", "https://taskroom.example.test").friends.list({}),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const response = await mf.dispatchFetch(
      "http://localhost/api/rpc/friends/add",
      {
        method: "POST",
        headers: {
          Origin: "https://untrusted.example.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          json: {
            projectId: "project-web",
            userId: "demo-member",
            operationId: op(),
          },
        }),
      },
    );
    expect(response.status).toBe(403);
  });
});
