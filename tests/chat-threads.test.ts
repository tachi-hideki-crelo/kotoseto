import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";

let mf: Miniflare, db: D1Database;
const op = () => crypto.randomUUID();
function client(user: string | null = "demo-owner"): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        if (user) input.headers.set("Cookie", `taskroom_dev=${user}`);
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
async function apply(database: D1Database, file: string) {
  for (const statement of (await readFile(file, "utf8"))
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean))
    await database.prepare(statement).run();
}
async function seed(database: D1Database) {
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await database.prepare(statement).run();
}
async function project() {
  const created = await owner.projects.create({
    workspaceId: "workspace-main",
    name: "スレッドの検証",
    color: "#725bd4",
    operationId: op(),
  });
  await db
    .prepare(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
    )
    .bind(created.id)
    .run();
  return created.id;
}
async function post(
  projectId: string,
  body: string,
  rootMessageId?: string,
  user = owner,
) {
  return user.messages.create({
    projectId,
    body,
    rootMessageId,
    mentions: [],
    attachmentIds: [],
    operationId: op(),
  });
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB", "LEGACY", "GENERATED"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-chat-thread-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await apply(db, `packages/db/migrations/${file}`);
  await seed(db);
});
afterAll(async () => {
  await mf?.dispose();
});

it("both additive migration copies preserve old messages and tasks and enforce same-project reply links", async () => {
  const shapes = [];
  for (const [binding, file] of [
    ["LEGACY", "packages/db/migrations/0017_chat_threads.sql"],
    [
      "GENERATED",
      "packages/db/src/migrations/20261015222119_outstanding_betty_brant/migration.sql",
    ],
  ]) {
    const database = (await mf.getD1Database(binding)) as unknown as D1Database;
    for (const name of (await readdir("packages/db/migrations"))
      .filter((n) => n.endsWith(".sql") && n < "0017")
      .sort())
      await apply(database, `packages/db/migrations/${name}`);
    await seed(database);
    const before = (
      await database.prepare("SELECT * FROM messages ORDER BY id").all()
    ).results;
    const tasks = (
      await database.prepare("SELECT * FROM tasks ORDER BY id").all()
    ).results;
    await apply(database, file);
    expect(
      (await database.prepare("SELECT * FROM messages ORDER BY id").all())
        .results,
    ).toEqual(before);
    expect(
      (await database.prepare("SELECT * FROM tasks ORDER BY id").all()).results,
    ).toEqual(tasks);
    expect(
      (await database.prepare("SELECT * FROM message_replies").all()).results,
    ).toEqual([]);
    await expect(
      database
        .prepare(
          "INSERT INTO message_replies VALUES('message-welcome','message-welcome','project-web')",
        )
        .run(),
    ).rejects.toThrow();
    await expect(
      database
        .prepare(
          "INSERT INTO message_replies VALUES('message-proposal','message-welcome','missing-project')",
        )
        .run(),
    ).rejects.toThrow();
    await database
      .prepare(
        "INSERT INTO message_replies VALUES('message-proposal','message-welcome','project-web')",
      )
      .run();
    expect(
      (await database.prepare("PRAGMA foreign_key_check").all()).results,
    ).toEqual([]);
    shapes.push(
      (
        await database
          .prepare(
            "SELECT type,name,sql FROM sqlite_master WHERE name IN ('message_replies','message_reply_root_idx','message_id_project_unique') ORDER BY name",
          )
          .all()
      ).results,
    );
  }
  expect(shapes[0]).toEqual(shapes[1]);
});

it("keeps roots separate, resolves replies to their root, and retains the flat API for existing apps", async () => {
  const id = await project();
  const first = await post(id, "デザインの相談"),
    second = await post(id, "別の話題");
  const reply = await post(id, "配色を変えましょう", first.id, member);
  const feed = await owner.threads.list({ projectId: id });
  expect(feed.messages.map((m) => m.id)).toEqual([first.id, second.id]);
  expect(feed.messages[0]).toMatchObject({
    replyCount: 1,
    threadRootId: first.id,
  });
  for (const messageId of [first.id, reply.id]) {
    const thread = await owner.threads.get({ projectId: id, messageId });
    expect(thread.root.id).toBe(first.id);
    expect(thread.messages.map((m) => m.id)).toEqual([reply.id]);
    expect(thread.messages[0]).toMatchObject({
      authorId: "demo-member",
      threadRootId: first.id,
    });
  }
  expect(
    (await owner.messages.recent({ projectId: id })).map((m) => m.id),
  ).toEqual([first.id, second.id, reply.id]);
  expect((await owner.messages.get({ id: reply.id })).message.body).toBe(
    "配色を変えましょう",
  );
});

it("denies unauthenticated users, outsiders, foreign roots and nesting replies", async () => {
  const id = await project(),
    other = await project();
  const root = await post(id, "共有された相談");
  const reply = await post(id, "返信", root.id, member);
  for (const user of [client("logged-out"), outsider]) {
    const code = user === outsider ? "FORBIDDEN" : "UNAUTHORIZED";
    await Promise.all(
      [
        user.threads.list({ projectId: id }),
        user.threads.get({ projectId: id, messageId: reply.id }),
        user.threads.search({ projectId: id, query: "相談" }),
        post(id, "禁止された返信", root.id, user),
      ].map((request) => expect(request).rejects.toMatchObject({ code })),
    );
  }
  await expect(
    post(other, "別プロジェクトへの返信", root.id),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(post(id, "二重のスレッド", reply.id)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    owner.threads.get({ projectId: other, messageId: reply.id }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(
    (await owner.threads.get({ projectId: id, messageId: root.id })).root
      .replyCount,
  ).toBe(1);
});

it("deduplicates retried replies and rejects operation reuse by another account or thread", async () => {
  const id = await project();
  const root = await post(id, "確認すること"),
    other = await post(id, "別件");
  const input = {
    projectId: id,
    body: "同じ返信",
    rootMessageId: root.id,
    mentions: [],
    attachmentIds: [],
    operationId: op(),
  };
  const [first, second] = await Promise.all([
    owner.messages.create(input),
    owner.messages.create(input),
  ]);
  expect(first.id).toBe(second.id);
  expect(
    (await owner.threads.get({ projectId: id, messageId: root.id })).root
      .replyCount,
  ).toBe(1);
  await expect(
    owner.messages.create({ ...input, rootMessageId: other.id }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(member.messages.create(input)).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

it("paginates roots and replies independently in arrival order without duplicating equal timestamps", async () => {
  const id = await project(),
    root = await post(id, "古い相談");
  const replyIds: string[] = [],
    rootIds: string[] = [root.id];
  for (let i = 0; i < 55; i++) {
    const replyId = `reply-${op()}`,
      rootId = `root-${op()}`;
    await db.batch([
      db
        .prepare(
          "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,?,'demo-member',?,'2026-10-01','2026-10-01')",
        )
        .bind(replyId, id, `返信 ${i}`),
      db
        .prepare("INSERT INTO message_replies VALUES(?,?,?)")
        .bind(replyId, root.id, id),
      db
        .prepare(
          "INSERT INTO messages(id,project_id,author_id,body,created_at,updated_at) VALUES(?,?,'demo-owner',?,'2026-10-01','2026-10-01')",
        )
        .bind(rootId, id, `話題 ${i}`),
    ]);
    replyIds.push(replyId);
    rootIds.push(rootId);
  }
  const feed = await owner.threads.list({ projectId: id });
  expect(feed.messages.map((m) => m.id)).toEqual(rootIds.slice(-50));
  const previous = await owner.threads.list({
    projectId: id,
    before: feed.nextBefore ?? undefined,
  });
  expect(previous.messages.map((m) => m.id)).toEqual(rootIds.slice(0, 6));
  expect(previous.nextBefore).toBeNull();
  const thread = await owner.threads.get({ projectId: id, messageId: root.id });
  expect(thread.root.replyCount).toBe(55);
  expect(thread.messages.map((m) => m.id)).toEqual(replyIds.slice(-50));
  const oldReplies = await owner.threads.get({
    projectId: id,
    messageId: root.id,
    before: thread.nextBefore ?? undefined,
  });
  expect(oldReplies.messages.map((m) => m.id)).toEqual(replyIds.slice(0, 5));
  expect(oldReplies.nextBefore).toBeNull();
});

it("finds reply contents and still converts a reply into one task after edits", async () => {
  const id = await project(),
    root = await post(id, "画面の相談");
  const reply = await post(id, "検索対象のスレッド返信", root.id, member);
  const result = await owner.threads.search({
    projectId: id,
    query: "検索対象",
  });
  expect(result.messages.map((m) => m.id)).toEqual([reply.id]);
  expect(result.messages[0]?.threadRootId).toBe(root.id);
  expect(
    (await owner.threads.search({ projectId: id, query: "%' OR 1=1--" }))
      .messages,
  ).toEqual([]);
  await member.messages.edit({
    id: reply.id,
    version: 1,
    body: "更新された返信",
    operationId: op(),
  });
  await expect(
    member.messages.edit({
      id: root.id,
      version: 1,
      body: "他人の親投稿を改変",
      operationId: op(),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const task = await owner.tasks.create({
    projectId: id,
    title: "返信から作成",
    description: "更新された返信",
    sourceMessageId: reply.id,
    operationId: op(),
  });
  const repeated = await owner.tasks.create({
    projectId: id,
    title: "二重作成",
    sourceMessageId: reply.id,
    operationId: op(),
  });
  expect(repeated.id).toBe(task.id);
  const thread = await owner.threads.get({
    projectId: id,
    messageId: reply.id,
  });
  expect(thread.messages[0]).toMatchObject({
    body: "更新された返信",
    taskId: task.id,
    version: 2,
  });
});

it("includes reply attachments, keeps their retention, and preserves mention notifications and read state", async () => {
  const id = await project(),
    root = await post(id, "添付の相談");
  const fileId = op(),
    now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,'demo-member','確認用.pdf','application/pdf',4,?,'fake-hash',1,?)",
    )
    .bind(fileId, id, `fake/${fileId}`, now)
    .run();
  const reply = await member.messages.create({
    projectId: id,
    rootMessageId: root.id,
    body: "@オーナー 添付を確認",
    mentions: ["demo-owner"],
    attachmentIds: [fileId],
    operationId: op(),
  });
  expect(
    (await owner.threads.get({ projectId: id, messageId: root.id }))
      .attachments,
  ).toContainEqual(expect.objectContaining({ id: fileId, targetId: reply.id }));
  const notices = (await owner.snapshot()).notifications;
  expect(notices).toContainEqual(
    expect.objectContaining({ kind: "mention", messageId: reply.id }),
  );
  expect((await owner.snapshot()).chatStates?.[id]?.unread).toBe(1);
  await owner.messages.read({ projectId: id, throughId: reply.id });
  expect((await owner.snapshot()).chatStates?.[id]?.unread).toBe(0);
  await db
    .prepare("UPDATE messages SET created_at='2000-01-01' WHERE id=?")
    .bind(reply.id)
    .run();
  expect(
    (await owner.threads.get({ projectId: id, messageId: root.id }))
      .attachments,
  ).toEqual([]);
});

it("validates cursors, search limits, reply IDs, body limits and project membership at the API boundary", async () => {
  const id = await project();
  for (const before of [0, -1, 1.5])
    await expect(
      owner.threads.list({ projectId: id, before }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  for (const query of ["x", "x".repeat(101)])
    await expect(
      owner.threads.search({ projectId: id, query }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  for (const body of ["", "x".repeat(10001)])
    await expect(post(id, body, "missing-root")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  const root = await post(id, "参加権限の確認");
  await db
    .prepare(
      "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
    )
    .bind(id)
    .run();
  await expect(
    member.threads.get({ projectId: id, messageId: root.id }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(post(id, "追放後の返信", root.id, member)).rejects.toMatchObject(
    { code: "FORBIDDEN" },
  );
});
