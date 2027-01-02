import { readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Context } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { readChat } from "../packages/api/src/services";

let mf: Miniflare;
let db: D1Database;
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
async function migrate(database: D1Database, names: string[]) {
  for (const name of names) {
    const migration = await readFile(
      `packages/db/migrations/${name}.sql`,
      "utf8",
    );
    for (const statement of migration
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await database.prepare(statement).run();
  }
}
async function seed(database: D1Database) {
  const seed = await readFile("scripts/seed.sql", "utf8");
  for (const statement of seed
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await database.prepare(statement).run();
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB", "MIGRATION_DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-chat-unread-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db, [
    "0001_initial",
    "0002_attachment_retention",
    "0003_mobile",
    "0004_completed_history",
    "0005_chat_unread",
    "0006_user_profiles",
    "0007_project_emoji",
    "0008_task_start",
    "0011_recurring_tasks",
    "0012_project_lifecycle",
    "0013_completion_notifications",
    "0014_login_confirmation",
    "0015_friends_invitations",
    "0018_message_deletion",
    "0025_account_deletion",
    "0026_report_block",
    "0033_task_categories",
  ]);
  await seed(db);
});
afterAll(async () => {
  await mf?.dispose();
});
async function project() {
  const result = await client().projects.create({
    workspaceId: "workspace-main",
    name: "チャット未読の検証",
    description: "",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  await db
    .prepare(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
    )
    .bind(result.id)
    .run();
  return result.id;
}
async function post(
  projectId: string,
  user = "demo-member",
  body = "相談があります",
) {
  return client(user).messages.create({
    projectId,
    body,
    mentions: [],
    attachmentIds: [],
    operationId: crypto.randomUUID(),
  });
}
async function state(projectId: string, user = "demo-owner") {
  return (await client(user).snapshot()).chatStates?.[projectId];
}
describe("project chat unread counts", () => {
  it("backfills existing messages and assigns new stable positions automatically", async () => {
    const legacy = (await mf.getD1Database(
      "MIGRATION_DB",
    )) as unknown as D1Database;
    await migrate(legacy, [
      "0001_initial",
      "0002_attachment_retention",
      "0003_mobile",
      "0004_completed_history",
    ]);
    await seed(legacy);
    await migrate(legacy, ["0005_chat_unread"]);
    const rows = await legacy
      .prepare(
        "SELECT m.id,mp.sequence FROM messages m JOIN message_positions mp ON mp.message_id=m.id ORDER BY mp.sequence",
      )
      .all<{ id: string; sequence: number }>();
    expect(rows.results.map((m) => m.id)).toEqual([
      "message-welcome",
      "message-proposal",
    ]);
    expect(rows.results.every((m) => m.sequence > 0)).toBe(true);
    await legacy
      .prepare(
        "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES('new-post','project-web','demo-member','hello','2026-01-01','2026-01-01')",
      )
      .run();
    const latest = await legacy
      .prepare(
        "SELECT sequence FROM message_positions WHERE message_id='new-post'",
      )
      .first<{ sequence: number }>();
    expect(latest?.sequence).toBeGreaterThan(rows.results[1]?.sequence ?? 0);
  });
  it("counts only other authors and persists read state independently for each account", async () => {
    const id = await project();
    await post(id, "demo-owner");
    await post(id);
    const latest = await post(id);
    expect((await state(id))?.unread).toBe(2);
    expect((await state(id, "demo-member"))?.unread).toBe(1);
    const result = await client().messages.read({
      projectId: id,
      throughId: latest.id,
    });
    expect(result.unread).toBe(0);
    expect(
      (await client().messages.read({ projectId: id, throughId: latest.id }))
        .lastReadSequence,
    ).toBe(result.lastReadSequence);
    expect((await state(id))?.unread).toBe(0);
    expect((await state(id, "demo-member"))?.unread).toBe(1);
    await post(id, "demo-owner");
    expect((await state(id))?.unread).toBe(0);
  });
  it("preserves newer incoming posts and does not regress on late or repeated acknowledgements", async () => {
    const id = await project();
    const first = await post(id);
    const second = await post(id);
    expect(
      (await client().messages.read({ projectId: id, throughId: first.id }))
        .unread,
    ).toBe(1);
    const read = await client().messages.read({
      projectId: id,
      throughId: second.id,
    });
    await post(id);
    await Promise.all([
      client().messages.read({ projectId: id, throughId: first.id }),
      client().messages.read({ projectId: id, throughId: second.id }),
    ]);
    expect(await state(id)).toMatchObject({
      unread: 1,
      lastReadSequence: read.lastReadSequence,
    });
  });
  it("uses arrival order even when timestamps match or move backwards", async () => {
    const id = await project();
    const dates = [
      "2026-10-10T00:00:00.000Z",
      "2026-10-10T00:00:00.000Z",
      "2025-01-01T00:00:00.000Z",
    ];
    const ids = ["z", "a", "b"].map(
      (letter) => `${letter}-${crypto.randomUUID()}`,
    );
    for (let index = 0; index < ids.length; index++) {
      await db
        .prepare(
          "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,?,'demo-member','same-time',?,?)",
        )
        .bind(ids[index], id, dates[index], dates[index])
        .run();
      if (index === 0)
        await client().messages.read({
          projectId: id,
          throughId: ids[index] as string,
        });
    }
    expect((await state(id))?.unread).toBe(2);
    const recent = await client().messages.recent({ projectId: id });
    expect(recent.map((m) => m.id)).toEqual(ids);
    await client().messages.read({
      projectId: id,
      throughId: ids[2] as string,
    });
    expect((await state(id))?.unread).toBe(0);
  });
  it("keeps other projects unread and treats edits as edits rather than new posts", async () => {
    const first = await project(),
      second = await project();
    const message = await post(first);
    await post(second);
    await client().messages.read({ projectId: first, throughId: message.id });
    await client("demo-member").messages.edit({
      id: message.id,
      version: 1,
      body: "編集後の相談",
      operationId: crypto.randomUUID(),
    });
    expect((await state(first))?.unread).toBe(0);
    expect((await state(second))?.unread).toBe(1);
  });
  it("counts all unread posts beyond the snapshot limit and fetches newest project posts independently", async () => {
    const id = await project(),
      other = await project();
    const now = new Date().toISOString();
    for (const projectId of [id, other]) {
      await db.batch(
        Array.from({ length: 225 }, (_, index) =>
          db
            .prepare(
              "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,?,'demo-member','bulk unread',?,?)",
            )
            .bind(
              `${projectId}-${index}`,
              projectId,
              projectId === other ? "2099-01-01T00:00:00.000Z" : now,
              now,
            ),
        ),
      );
    }
    const snapshot = await client().snapshot();
    expect(snapshot.messages).toHaveLength(200);
    expect(snapshot.messages.some((m) => m.projectId === id)).toBe(false);
    expect(snapshot.chatStates?.[id]?.unread).toBe(225);
    const recent = await client().messages.recent({ projectId: id });
    expect(recent).toHaveLength(50);
    expect(recent.at(-1)?.id).toBe(`${id}-224`);
    await client().messages.read({
      projectId: id,
      throughId: recent.at(-1)?.id as string,
    });
    expect((await state(id))?.unread).toBe(0);
    expect((await state(other))?.unread).toBe(225);
  });
  it("rejects unauthenticated callers, nonmembers and cursors from another project", async () => {
    const first = await project(),
      second = await project();
    const message = await post(first);
    await expect(
      client("logged-out").messages.read({
        projectId: first,
        throughId: message.id,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      client("demo-outsider").messages.read({
        projectId: first,
        throughId: message.id,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client("demo-outsider").messages.recent({ projectId: first }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client().messages.read({ projectId: second, throughId: message.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      client().messages.read({
        projectId: first,
        throughId: "missing-message",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      client().messages.read({ projectId: "", throughId: message.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await state(first))?.unread).toBe(1);
    expect(
      (await client("demo-outsider").snapshot()).chatStates?.[first],
    ).toBeUndefined();
  });
  it("removes per-user read state on membership revocation and blocks later writes", async () => {
    const id = await project();
    const message = await post(id, "demo-owner");
    await client("demo-member").messages.read({
      projectId: id,
      throughId: message.id,
    });
    await client().projects.removeMember({
      projectId: id,
      userId: "demo-member",
      operationId: crypto.randomUUID(),
    });
    expect(
      await db
        .prepare(
          "SELECT 1 FROM chat_read_states WHERE project_id=? AND user_id='demo-member'",
        )
        .bind(id)
        .first(),
    ).toBeNull();
    await expect(
      client("demo-member").messages.read({
        projectId: id,
        throughId: message.id,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (await client("demo-member").snapshot()).chatStates?.[id],
    ).toBeUndefined();
  });
  it("guards the actual write if membership is revoked after initial authorization", async () => {
    const id = await project();
    const message = await post(id, "demo-owner");
    const racingDb = {
      prepare: (query: string) => ({
        bind: (...values: unknown[]) => {
          const statement = db.prepare(query).bind(...values);
          if (query.startsWith("INSERT INTO chat_read_states")) {
            return {
              run: async () => {
                await db
                  .prepare(
                    "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
                  )
                  .bind(id)
                  .run();
                return statement.run();
              },
            } as D1PreparedStatement;
          }
          return statement;
        },
      }),
    } as unknown as D1Database;
    const context = {
      env: { DB: racingDb },
      user: { id: "demo-member" },
    } as Context;
    await expect(
      readChat(context, { projectId: id, throughId: message.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await db
        .prepare("SELECT 1 FROM chat_read_states WHERE project_id=?")
        .bind(id)
        .first(),
    ).toBeNull();
  });
});
