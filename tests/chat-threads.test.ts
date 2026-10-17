import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { taskFieldsSchema } from "@taskroom/shared";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Context } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  createTask,
  deleteMessage,
  editMessage,
} from "../packages/api/src/services";

let mf: Miniflare, db: D1Database;
const op = () => crypto.randomUUID();
function client(
  user: string | null = "demo-owner",
  url = "http://localhost/api/rpc",
  origin?: string,
): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url,
      fetch: async (request, init) => {
        const input = new Request(request, init);
        if (user) input.headers.set("Cookie", `taskroom_dev=${user}`);
        if (origin) input.headers.set("Origin", origin);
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
async function storedMessage(id: string) {
  return Promise.all([
    db.prepare("SELECT * FROM messages WHERE id=?").bind(id).first(),
    db
      .prepare(
        "SELECT * FROM attachment_links WHERE target_type='message' AND target_id=?",
      )
      .bind(id)
      .all()
      .then(({ results }) => results),
    db
      .prepare("SELECT * FROM notifications WHERE message_id=?")
      .bind(id)
      .all()
      .then(({ results }) => results),
    db
      .prepare("SELECT * FROM message_replies WHERE message_id=?")
      .bind(id)
      .all()
      .then(({ results }) => results),
  ]);
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: [
      "DB",
      "LEGACY",
      "GENERATED",
      "DELETE_LEGACY",
      "DELETE_GENERATED",
    ],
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

it("both deletion migrations preserve existing messages, tasks and reply relationships", async () => {
  for (const [binding, file] of [
    ["DELETE_LEGACY", "packages/db/migrations/0018_message_deletion.sql"],
    [
      "DELETE_GENERATED",
      "packages/db/src/migrations/20261017074417_message_deletion/migration.sql",
    ],
  ]) {
    const database = (await mf.getD1Database(binding)) as unknown as D1Database;
    for (const name of (await readdir("packages/db/migrations"))
      .filter((name) => name.endsWith(".sql") && name < "0018")
      .sort())
      await apply(database, `packages/db/migrations/${name}`);
    await seed(database);
    await database
      .prepare(
        "INSERT INTO message_replies VALUES('message-proposal','message-welcome','project-web')",
      )
      .run();
    const before = (
      await database.prepare("SELECT * FROM messages ORDER BY id").all()
    ).results;
    const replies = (
      await database.prepare("SELECT * FROM message_replies").all()
    ).results;
    const tasks = (
      await database.prepare("SELECT * FROM tasks ORDER BY id").all()
    ).results;
    await apply(database, file);
    expect(
      (await database.prepare("SELECT * FROM messages ORDER BY id").all())
        .results,
    ).toEqual(before.map((message) => ({ ...message, deleted_at: null })));
    expect(
      (await database.prepare("SELECT * FROM message_replies").all()).results,
    ).toEqual(replies);
    expect(
      (await database.prepare("SELECT * FROM tasks ORDER BY id").all()).results,
    ).toEqual(tasks);
  }
});

it("authors delete their posts and remove their shared attachments, mentions, search results and unread counts", async () => {
  const id = await project(),
    fileId = op(),
    objectKey = `fake/${fileId}`;
  await db
    .prepare(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,'demo-member','確認用.pdf','application/pdf',4,?,'fake-hash',1,?)",
    )
    .bind(fileId, id, objectKey, new Date().toISOString())
    .run();
  await (await mf.getR2Bucket("FILES")).put(objectKey, "test");
  const message = await member.messages.create({
    projectId: id,
    body: "@オーナー 削除前だけ検索できる本文",
    mentions: ["demo-owner"],
    attachmentIds: [fileId],
    operationId: op(),
  });
  expect((await owner.snapshot()).chatStates?.[id]?.unread).toBe(1);
  const download = () =>
    mf.dispatchFetch(`http://localhost/api/files/${fileId}`, {
      headers: { Cookie: "taskroom_dev=demo-owner" },
    });
  expect((await download()).status).toBe(200);
  await expect(
    member.messages.delete({ id: message.id, version: 2, operationId: op() }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    (await owner.threads.get({ projectId: id, messageId: message.id }))
      .attachments,
  ).toHaveLength(1);
  expect(
    (await owner.snapshot()).notifications.some(
      (notice) => notice.messageId === message.id,
    ),
  ).toBe(true);
  expect((await download()).status).toBe(200);
  const input = { id: message.id, version: 1, operationId: op() };
  await member.messages.delete(input);
  await expect(member.messages.delete(input)).resolves.toEqual({
    id: message.id,
  });
  const saved = (await owner.threads.list({ projectId: id })).messages[0];
  expect(saved).toMatchObject({
    id: message.id,
    body: "このメッセージは削除されました。",
    mentions: [],
    version: 2,
  });
  expect(saved?.deletedAt).toBeTruthy();
  expect(
    (await owner.threads.get({ projectId: id, messageId: message.id }))
      .attachments,
  ).toEqual([]);
  expect(
    (await owner.threads.search({ projectId: id, query: "削除前" })).messages,
  ).toEqual([]);
  expect(
    (await owner.messages.search({ projectId: id, query: "削除されました" }))
      .messages,
  ).toEqual([]);
  expect(
    (await owner.snapshot()).notifications.some(
      (notice) => notice.messageId === message.id,
    ),
  ).toBe(false);
  expect((await owner.snapshot()).chatStates?.[id]?.unread).toBe(0);
  expect((await download()).status).toBe(403);
  await expect(owner.messages.get({ id: message.id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(
    member.messages.edit({
      id: message.id,
      body: "復活させる",
      version: 2,
      operationId: op(),
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    owner.tasks.create({
      projectId: id,
      title: "削除後の変換",
      sourceMessageId: message.id,
      operationId: op(),
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("preserves other people's replies and converted tasks when an author deletes a thread root", async () => {
  const id = await project(),
    fileId = op(),
    objectKey = `fake/${fileId}`;
  await db
    .prepare(
      "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,'demo-owner','タスクへ残す.pdf','application/pdf',4,?,'fake-hash',1,?)",
    )
    .bind(fileId, id, objectKey, new Date().toISOString())
    .run();
  await (await mf.getR2Bucket("FILES")).put(objectKey, "test");
  const root = await owner.messages.create({
    projectId: id,
    body: "削除する親投稿",
    attachmentIds: [fileId],
    operationId: op(),
  });
  const reply = await post(id, "残す別メンバーの返信", root.id, member);
  const task = await owner.tasks.create({
    projectId: id,
    title: "残すタスク",
    description: "独立した業務データ",
    sourceMessageId: root.id,
    operationId: op(),
  });
  await owner.messages.delete({ id: root.id, version: 1, operationId: op() });
  const thread = await member.threads.get({
    projectId: id,
    messageId: reply.id,
  });
  expect(thread.root.deletedAt).toBeTruthy();
  expect(thread.root.replyCount).toBe(1);
  expect(thread.messages.map((message) => message.id)).toEqual([reply.id]);
  expect((await owner.tasks.get({ id: task.id })).task).toMatchObject({
    title: "残すタスク",
    description: "独立した業務データ",
  });
  expect((await owner.tasks.get({ id: task.id })).attachments).toContainEqual(
    expect.objectContaining({ id: fileId }),
  );
  expect(thread.attachments).toEqual([]);
  expect(
    (
      await mf.dispatchFetch(`http://localhost/api/files/${fileId}`, {
        headers: { Cookie: "taskroom_dev=demo-member" },
      })
    ).status,
  ).toBe(200);
  await post(id, "削除後も同じスレッドへ返信", root.id, member);
  expect(
    (await owner.threads.get({ projectId: id, messageId: root.id })).messages,
  ).toHaveLength(2);
  await member.messages.delete({ id: reply.id, version: 1, operationId: op() });
  expect(
    (await owner.threads.get({ projectId: id, messageId: root.id })).messages[0]
      ?.deletedAt,
  ).toBeTruthy();
});

it("replays a completed conversion after its source was deleted without creating another task", async () => {
  const id = await project();
  const root = await post(id, "応答を失った変換の元投稿");
  const input = {
    projectId: id,
    title: "応答を失っても維持するタスク",
    sourceMessageId: root.id,
    operationId: op(),
  };
  const task = await owner.tasks.create(input);
  await owner.messages.delete({ id: root.id, version: 1, operationId: op() });
  expect(await owner.tasks.create(input)).toEqual(task);
  await expect(
    owner.tasks.create({ ...input, title: "操作IDの改ざん" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    owner.tasks.create({ ...input, operationId: op() }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(outsider.tasks.create(input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(
    (await owner.snapshot()).tasks.filter(
      (item) => item.sourceMessageId === root.id,
    ),
  ).toHaveLength(1);
});

it.each(["existing", "concurrent"] as const)(
  "replays a %s task reuse after the source is deleted while retaining membership checks",
  async (path) => {
    const id = await project();
    const root = await post(id, "再利用の応答を失った元投稿");
    const task = await owner.tasks.create({
      projectId: id,
      title: "最初の変換",
      sourceMessageId: root.id,
      operationId: op(),
    });
    const input = {
      ...taskFieldsSchema.parse({ title: "別の利用者による変換" }),
      projectId: id,
      sourceMessageId: root.id,
      operationId: op(),
    };
    let missedLookup = false;
    const context = {
      env: {
        DB: {
          prepare: (query: string) => {
            if (
              path === "concurrent" &&
              !missedLookup &&
              query.startsWith("SELECT id FROM tasks WHERE source_message_id=")
            ) {
              // Simulate the other conversion committing just after this lookup.
              missedLookup = true;
              return {
                bind: () => ({ first: async () => null }),
              } as unknown as D1PreparedStatement;
            }
            return db.prepare(query);
          },
          batch: db.batch.bind(db),
        },
      },
      user: { id: "demo-member" },
    } as Context;
    const convert = (request = input) =>
      path === "existing"
        ? member.tasks.create(request)
        : createTask(context, request);
    const reused = await convert();
    expect(reused).toEqual({ id: task.id, reused: true });
    expect(missedLookup).toBe(path === "concurrent");
    await owner.messages.delete({ id: root.id, version: 1, operationId: op() });
    expect(await convert()).toEqual(reused);
    await expect(
      convert({ ...input, title: "操作IDの改ざん" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      convert({ ...input, operationId: op() }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db
      .prepare("DELETE FROM project_members WHERE project_id=? AND user_id=?")
      .bind(id, "demo-member")
      .run();
    await expect(convert()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (await owner.snapshot()).tasks.filter(
        (item) => item.sourceMessageId === root.id,
      ),
    ).toHaveLength(1);
  },
);

it.each([
  ["channel", "demo-owner", "demo-member"],
  ["channel", "demo-member", "demo-owner"],
  ["reply", "demo-owner", "demo-member"],
  ["reply", "demo-member", "demo-owner"],
] as const)(
  "only the author %s/%s may edit or delete a post, even when the other user is an admin",
  async (kind, authorId, otherId) => {
    const id = await project(),
      author = client(authorId),
      root = kind === "reply" ? await post(id, "返信先") : undefined,
      fileId = op();
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,?,'架空の確認資料.txt','text/plain',4,?,'fake-hash',1,?)",
      )
      .bind(fileId, id, authorId, `fake/${fileId}`, new Date().toISOString())
      .run();
    const message = await author.messages.create({
      projectId: id,
      body: "本人だけが変更できる本文",
      mentions: [otherId],
      attachmentIds: [fileId],
      rootMessageId: root?.id,
      operationId: op(),
    });
    const original = await storedMessage(message.id);
    for (const user of [client(otherId), outsider]) {
      for (const method of ["edit", "delete"] as const) {
        const base = { id: message.id, version: 1, operationId: op() };
        const request =
          method === "edit"
            ? user.messages.edit({ ...base, body: "他人による改変" })
            : user.messages.delete(base);
        await expect(request).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(
          await db
            .prepare("SELECT id FROM operations WHERE id=?")
            .bind(base.operationId)
            .first(),
        ).toBeNull();
      }
    }
    const forged = {
      id: message.id,
      version: 1,
      operationId: op(),
      body: "偽装",
      authorId: otherId,
      role: "admin",
    };
    await expect(client(otherId).messages.edit(forged)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(client(otherId).messages.delete(forged)).rejects.toMatchObject(
      { code: "BAD_REQUEST" },
    );
    for (const method of ["edit", "delete"] as const) {
      const base = { id: message.id, version: 1, operationId: op() };
      const anonymous = client(
        null,
        "http://unauthenticated.example.test/api/rpc",
      );
      await expect(
        method === "edit"
          ? anonymous.messages.edit({ ...base, body: "未認証" })
          : anonymous.messages.delete(base),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    expect(await storedMessage(message.id)).toEqual(original);

    const edit = {
      id: message.id,
      version: 1,
      operationId: op(),
      body: "本人の編集",
    };
    await author.messages.edit(edit);
    await expect(author.messages.edit(edit)).resolves.toEqual({
      id: message.id,
    });
    await expect(client(otherId).messages.edit(edit)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      (await author.messages.get({ id: message.id })).message,
    ).toMatchObject({ body: "本人の編集", version: 2 });
    const removal = { id: message.id, version: 2, operationId: op() };
    await author.messages.delete(removal);
    await expect(author.messages.delete(removal)).resolves.toEqual({
      id: message.id,
    });
    await expect(
      client(otherId).messages.delete(removal),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const deleted = await author.threads.get({
      projectId: id,
      messageId: message.id,
    });
    const saved = root
      ? deleted.messages.find((item) => item.id === message.id)
      : deleted.root;
    expect(saved).toMatchObject({
      body: "このメッセージは削除されました。",
      version: 3,
    });
    expect(saved?.deletedAt).toBeTruthy();
  },
);

it.each([
  ["edit", "membership"],
  ["delete", "membership"],
  ["edit", "author"],
  ["delete", "author"],
] as const)(
  "rolls back %s if %s changes between authorization and the transaction",
  async (method, change) => {
    const id = await project();
    const message = await owner.messages.create({
      projectId: id,
      body: "途中で権限が変わる投稿",
      mentions: ["demo-member"],
      operationId: op(),
    });
    const input = {
      id: message.id,
      version: 1,
      operationId: op(),
      body: "更新してはいけない本文",
    };
    let before: Awaited<ReturnType<typeof storedMessage>> | undefined;
    const context = {
      env: {
        DB: {
          prepare: db.prepare.bind(db),
          batch: async (statements: D1PreparedStatement[]) => {
            if (change === "membership")
              await db
                .prepare(
                  "DELETE FROM project_members WHERE project_id=? AND user_id='demo-owner'",
                )
                .bind(id)
                .run();
            else
              await db
                .prepare(
                  "UPDATE messages SET author_id='demo-member' WHERE id=?",
                )
                .bind(message.id)
                .run();
            before = await storedMessage(message.id);
            return db.batch(statements);
          },
        },
      },
      user: { id: "demo-owner" },
    } as Context;
    await expect(
      (method === "edit" ? editMessage : deleteMessage)(context, input),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(before).toBeDefined();
    expect(await storedMessage(message.id)).toEqual(before);
    expect(
      await db
        .prepare("SELECT id FROM operations WHERE id=?")
        .bind(input.operationId)
        .first(),
    ).toBeNull();
  },
);

it("enforces deletion permissions and version conflicts at the API, including retries and removed members", async () => {
  const id = await project(),
    root = await post(id, "管理者の投稿"),
    reply = await post(id, "一般メンバーの投稿", root.id, member);
  const input = { id: root.id, version: 1, operationId: op() };
  for (const user of [
    client("logged-out"),
    client(null, "http://unauthenticated.example.test/api/rpc"),
    client("expired-session"),
  ])
    await expect(user.messages.delete(input)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  for (const user of [member, outsider])
    await expect(user.messages.delete(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  await expect(
    client(
      "demo-owner",
      "http://localhost/api/rpc",
      "https://untrusted.example.test",
    ).messages.delete(input),
  ).rejects.toMatchObject({ status: 403 });
  await owner.messages.edit({
    ...input,
    body: "競合する更新",
    operationId: op(),
  });
  await expect(owner.messages.delete(input)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect((await owner.messages.get({ id: root.id })).message.body).toBe(
    "競合する更新",
  );
  expect(
    await db
      .prepare("SELECT id FROM operations WHERE id=?")
      .bind(input.operationId)
      .first(),
  ).toBeNull();
  const removal = { id: reply.id, version: 1, operationId: op() };
  await member.messages.delete(removal);
  await expect(owner.messages.delete(removal)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    member.messages.delete({ ...removal, version: 2 }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await db
    .prepare(
      "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
    )
    .bind(id)
    .run();
  await expect(member.messages.delete(removal)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const adminTarget = await post(id, "退会者の投稿も管理者は削除できない");
  await db
    .prepare("UPDATE messages SET author_id='demo-member' WHERE id=?")
    .bind(adminTarget.id)
    .run();
  await expect(
    owner.messages.delete({
      id: adminTarget.id,
      version: 1,
      operationId: op(),
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  for (const version of [0, -1, 1.5])
    await expect(
      owner.messages.delete({ id: root.id, version, operationId: op() }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    owner.messages.delete({
      id: "x".repeat(201),
      version: 1,
      operationId: op(),
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    owner.messages.delete({ id: "' OR 1=1--", version: 1, operationId: op() }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
});
