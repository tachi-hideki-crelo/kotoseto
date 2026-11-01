import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare, Response as RuntimeResponse } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  emailBlocksUser,
  isBlocking,
  isBlockingEmail,
} from "../packages/api/src/blocks";
import type { Context } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const op = () => crypto.randomUUID();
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
      BETTER_AUTH_SECRET: "local-only-block-test-secret-not-a-production-key",
      OWNER_EMAIL: "owner@example.test",
    },
    outboundService: async () => new RuntimeResponse(null, { status: 404 }),
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db);
});
afterAll(async () => {
  await mf?.dispose();
});

const run = (query: string, ...values: unknown[]) =>
  db
    .prepare(query)
    .bind(...values)
    .run();
const all = async <T = Record<string, unknown>>(
  query: string,
  ...values: unknown[]
) =>
  (
    await db
      .prepare(query)
      .bind(...values)
      .all<T>()
  ).results;
const count = async (query: string, ...values: unknown[]) =>
  (
    await db
      .prepare(query)
      .bind(...values)
      .first<{ n: number }>()
  )?.n;
const owner = client("demo-owner");
const NOT_FOUND = { code: "NOT_FOUND", message: "見つかりません" };

beforeEach(async () => {
  await run("DELETE FROM user_blocks");
  await run(
    "DELETE FROM friends WHERE user_id IN ('demo-owner','demo-member')",
  );
  await run("DELETE FROM notifications WHERE id LIKE 'note-%'");
  await run("DELETE FROM invitations WHERE id LIKE 'inv-%'");
});

describe("blocks", () => {
  it("blocks a co-member, lists them and syncs the id", async () => {
    expect((await owner.snapshot()).blockedUserIds).toEqual([]);
    expect(await owner.blocks.list()).toEqual([]);
    expect(
      await owner.blocks.add({ userId: "demo-member", operationId: op() }),
    ).toEqual({ ok: true });
    const list = await owner.blocks.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      userId: "demo-member",
      name: "佐藤 美咲",
      image: null,
    });
    expect(Date.parse(list[0].createdAt)).not.toBeNaN();
    expect((await owner.snapshot()).blockedUserIds).toEqual(["demo-member"]);
    // A second add with a new operation id also succeeds and keeps one row.
    expect(
      await owner.blocks.add({ userId: "demo-member", operationId: op() }),
    ).toEqual({ ok: true });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM user_blocks WHERE blocker_id='demo-owner' AND blocked_id='demo-member'",
      ),
    ).toBe(1);
    // The other side is not told and sees nothing.
    expect((await client("demo-member").snapshot()).blockedUserIds).toEqual([]);
  });

  it("removes friend rows stored only by the blocked person's email", async () => {
    const now = new Date().toISOString();
    await run(
      "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('friend-email-only','demo-owner','Member@Example.test',NULL,?),('friend-email-keep','demo-owner','outsider@example.test',NULL,?),('friend-email-reverse','demo-member','owner@example.test',NULL,?)",
      now,
      now,
      now,
    );
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    expect(
      (
        await all<{ id: string }>(
          "SELECT id FROM friends WHERE id LIKE 'friend-email-%' ORDER BY id",
        )
      ).map((r) => r.id),
    ).toEqual(["friend-email-keep", "friend-email-reverse"]);
  });

  it("removes the friend row and the blocked user's notifications", async () => {
    const now = new Date().toISOString();
    await run(
      "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('friend-block-member','demo-owner','member@example.test','demo-member',?),('friend-block-other','demo-owner','outsider@example.test','demo-outsider',?),('friend-block-reverse','demo-member','owner@example.test','demo-owner',?)",
      now,
      now,
      now,
    );
    await run(
      "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at,actor_id) VALUES('note-from-member','demo-owner','project-web','mention','from member','block-test:1',?,'demo-member'),('note-from-other','demo-owner','project-web','mention','from other','block-test:2',?,'demo-outsider'),('note-no-actor','demo-owner','project-web','mention','no actor','block-test:3',?,NULL),('note-to-member','demo-member','project-web','mention','to member','block-test:4',?,'demo-owner')",
      now,
      now,
      now,
      now,
    );
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    expect(
      (
        await all<{ id: string }>(
          "SELECT id FROM friends WHERE id LIKE 'friend-block-%' ORDER BY id",
        )
      ).map((r) => r.id),
    ).toEqual(["friend-block-other", "friend-block-reverse"]);
    expect(
      (
        await all<{ id: string }>(
          "SELECT id FROM notifications WHERE id LIKE 'note-%' ORDER BY id",
        )
      ).map((r) => r.id),
    ).toEqual(["note-no-actor", "note-from-other", "note-to-member"].sort());
  });

  it("keeps pending invitations from the blocked user unrevoked", async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 86_400_000).toISOString();
    const invite = (
      id: string,
      email: string,
      inviter: string,
      acceptedBy: string | null = null,
    ) =>
      run(
        "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,accepted_by,revoked,inviter_id,inviter_name,project_name,mail_status,created_at) VALUES(?,?,?,?,?,?,0,?,'','','sent',?)",
        id,
        "project-web",
        email,
        `hash-${id}`,
        future,
        acceptedBy,
        inviter,
        now.toISOString(),
      );
    await invite("inv-to-owner", "owner@example.test", "demo-member");
    await invite("inv-to-owner-case", "Owner@Example.Test", "demo-member");
    await invite("inv-to-other", "outsider@example.test", "demo-member");
    await invite("inv-from-other", "owner@example.test", "demo-outsider");
    await invite(
      "inv-accepted",
      "owner@example.test",
      "demo-member",
      "demo-owner",
    );
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    const states = Object.fromEntries(
      (
        await all<{ id: string; revoked: number }>(
          "SELECT id,revoked FROM invitations WHERE id LIKE 'inv-%'",
        )
      ).map((r) => [r.id, r.revoked]),
    );
    // Revoking would show the inviter that they were blocked.
    expect(states).toEqual({
      "inv-to-owner": 0,
      "inv-to-owner-case": 0,
      "inv-to-other": 0,
      "inv-from-other": 0,
      "inv-accepted": 0,
    });
  });

  it("allows blocking the author of a remaining message after they leave", async () => {
    const created = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "投稿者がいなくなる",
      color: "#6686b0",
      operationId: op(),
    });
    await run(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-newcomer','member')",
      created.id,
    );
    const newcomer = client("demo-newcomer");
    await newcomer.messages.create({
      projectId: created.id,
      body: "こんにちは",
      mentions: [],
      attachmentIds: [],
      operationId: op(),
    });
    await newcomer.projects.leave({ projectId: created.id, operationId: op() });
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM project_members WHERE user_id='demo-newcomer'",
      ),
    ).toBe(0);
    await expect(
      owner.blocks.add({ userId: "demo-newcomer", operationId: op() }),
    ).resolves.toEqual({ ok: true });
    expect((await owner.snapshot()).blockedUserIds).toEqual(["demo-newcomer"]);
  });

  it("allows blocking a person who only has a pending invitation to the viewer", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    await run(
      "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,revoked,inviter_id,inviter_name,project_name,mail_status,created_at) VALUES('inv-related','project-private','OWNER@example.test','hash-inv-related',?,0,'demo-outsider','','','sent',?)",
      future,
      new Date().toISOString(),
    );
    try {
      await expect(
        owner.blocks.add({ userId: "demo-outsider", operationId: op() }),
      ).resolves.toEqual({ ok: true });
    } finally {
      await run("DELETE FROM invitations WHERE id='inv-related'");
    }
  });

  it("allows blocking a friend who shares nothing else", async () => {
    await run(
      "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('friend-only','demo-owner','outsider@example.test','demo-outsider',?)",
      new Date().toISOString(),
    );
    try {
      await expect(
        owner.blocks.add({ userId: "demo-outsider", operationId: op() }),
      ).resolves.toEqual({ ok: true });
    } finally {
      await run("DELETE FROM friends WHERE id='friend-only'");
    }
  });

  it("lets the blocker still fetch the blocked person's avatar", async () => {
    const id = "7b1c1f43-3f8e-4b3a-9a3a-0a1b2c3d4e5f";
    await (await mf.getR2Bucket("FILES")).put(
      "profiles/block-test/avatar",
      new Uint8Array([1, 2, 3]),
    );
    const now = new Date().toISOString();
    await run(
      "INSERT INTO profile_avatars(id,user_id,mime,size,object_key,hash,ready,created_at) VALUES(?,'demo-outsider','image/png',3,'profiles/block-test/avatar','hash',1,?)",
      id,
      now,
    );
    await run(
      "INSERT INTO user_profiles(user_id,name,avatar_id,version,updated_at) VALUES('demo-outsider',NULL,?,1,?)",
      id,
      now,
    );
    await run(
      "INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES('friend-avatar','demo-owner','outsider@example.test','demo-outsider',?)",
      now,
    );
    const get = async (user: string, url: string) => {
      const response = await mf.dispatchFetch(`http://localhost${url}`, {
        headers: { Cookie: `taskroom_dev=${user}` },
      });
      await response.arrayBuffer();
      return response.status;
    };
    try {
      await owner.blocks.add({ userId: "demo-outsider", operationId: op() });
      // Blocking removed the friend row, the only relation they had.
      expect(
        await count(
          "SELECT COUNT(*) AS n FROM friends WHERE id='friend-avatar'",
        ),
      ).toBe(0);
      const [blocked] = await owner.blocks.list();
      expect(blocked.image).toBe(`/api/profile/avatars/${id}`);
      expect(await get("demo-owner", blocked.image ?? "")).toBe(200);
      expect(await get("demo-newcomer", blocked.image ?? "")).toBe(404);
    } finally {
      await run("DELETE FROM user_profiles WHERE user_id='demo-outsider'");
      await run("DELETE FROM profile_avatars WHERE user_id='demo-outsider'");
    }
  });

  it("hides whether a stranger exists", async () => {
    await expect(
      owner.blocks.add({ userId: "demo-outsider", operationId: op() }),
    ).rejects.toMatchObject(NOT_FOUND);
    await expect(
      owner.blocks.add({ userId: "no-such-user", operationId: op() }),
    ).rejects.toMatchObject(NOT_FOUND);
    await expect(
      owner.blocks.add({ userId: "demo-owner", operationId: op() }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "自分はブロックできません",
    });
    expect(await count("SELECT COUNT(*) AS n FROM user_blocks")).toBe(0);
  });

  it("answers block lookups in both directions", async () => {
    const ctx = { env: { DB: db } } as unknown as Context;
    expect(await isBlocking(ctx, "demo-owner", "demo-member")).toBe(false);
    expect(
      await emailBlocksUser(ctx, "owner@example.test", "demo-member"),
    ).toBe(false);
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    expect(await isBlocking(ctx, "demo-owner", "demo-member")).toBe(true);
    // Not symmetric.
    expect(await isBlocking(ctx, "demo-member", "demo-owner")).toBe(false);
    // By the blocked person's address, any case.
    expect(
      await isBlockingEmail(ctx, "demo-owner", "Member@Example.test"),
    ).toBe(true);
    expect(
      await isBlockingEmail(ctx, "demo-member", "owner@example.test"),
    ).toBe(false);
    // The account with that email (any case) blocked the user.
    expect(
      await emailBlocksUser(ctx, "Owner@Example.test", "demo-member"),
    ).toBe(true);
    expect(await emailBlocksUser(ctx, "owner@example.test", "demo-owner")).toBe(
      false,
    );
    expect(
      await emailBlocksUser(ctx, "member@example.test", "demo-owner"),
    ).toBe(false);
    expect(
      await emailBlocksUser(ctx, "nobody@example.test", "demo-member"),
    ).toBe(false);
  });

  it("unblocks", async () => {
    await owner.blocks.add({ userId: "demo-member", operationId: op() });
    expect(
      await owner.blocks.remove({ userId: "demo-member", operationId: op() }),
    ).toEqual({ ok: true });
    expect(await owner.blocks.list()).toEqual([]);
    expect((await owner.snapshot()).blockedUserIds).toEqual([]);
    // Removing a block that does not exist also succeeds.
    expect(
      await owner.blocks.remove({ userId: "demo-member", operationId: op() }),
    ).toEqual({ ok: true });
  });

  it("replays the same operation id", async () => {
    const operationId = op();
    await owner.blocks.add({ userId: "demo-member", operationId });
    await owner.blocks.remove({ userId: "demo-member", operationId: op() });
    // The recorded result is returned and nothing is blocked again.
    await expect(
      owner.blocks.add({ userId: "demo-member", operationId }),
    ).resolves.toEqual({ ok: true });
    expect(await owner.blocks.list()).toEqual([]);
  });

  it("deletes block rows on account deletion", async () => {
    const now = new Date().toISOString();
    await run(
      "INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES('demo-leaver','demo-owner',?),('demo-member','demo-leaver',?),('demo-owner','demo-member',?)",
      now,
      now,
      now,
    );
    await client("demo-leaver").account.delete({
      decisions: [],
      confirmation: "退会する",
      operationId: op(),
    });
    expect(
      (
        await all<{ blocker_id: string; blocked_id: string }>(
          "SELECT blocker_id,blocked_id FROM user_blocks",
        )
      ).map((r) => `${r.blocker_id}>${r.blocked_id}`),
    ).toEqual(["demo-owner>demo-member"]);
  });
});
