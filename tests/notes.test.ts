import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  NOTE_PAGE_SIZE,
  noteExport,
  statusesForBoard,
  viewSchema,
} from "../packages/shared/src/index";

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
const fields = {
  title: "個人の下書き",
  body: "まだ共有しない内容\n二行目です。",
};
const taskFields = {
  title: "変換したタスク",
  description: fields.body,
  projectId: "project-web",
  status: "todo" as const,
  priority: "none" as const,
  assigneeId: null,
  dueDate: null,
  dueAt: null,
  attachmentIds: [],
};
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
      BETTER_AUTH_SECRET: "local-only-not-a-production-secret-taskroom-test",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const file of (await readdir("packages/db/migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    for (const statement of (
      await readFile(`packages/db/migrations/${file}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((text) => text.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  }
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((text) => text.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

describe("personal notes authorization and writes", () => {
  it("only the owner can read, search, edit, delete or convert a note", async () => {
    const note = await owner.notes.create({ ...fields, operationId: op() });
    expect(await owner.notes.get({ id: note.id })).toEqual(note);
    for (const other of [member, outsider]) {
      expect((await other.notes.list({ query: fields.title })).notes).toEqual(
        [],
      );
      await expect(other.notes.get({ id: note.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(
        other.notes.update({
          ...fields,
          id: note.id,
          version: 1,
          operationId: op(),
          body: "tampered",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        other.notes.delete({ id: note.id, version: 1, operationId: op() }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        other.notes.convert({
          ...taskFields,
          noteId: note.id,
          noteVersion: 1,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(await owner.notes.get({ id: note.id })).toEqual(note);
    await expect(client("logged-out").notes.list({})).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
  it("validates blank titles, maximum lengths and versions", async () => {
    for (const invalid of [
      { title: "x".repeat(201), body: "" },
      { title: "x", body: "x".repeat(10001) },
      { title: "  ", body: " \n" },
    ])
      await expect(
        owner.notes.create({ ...invalid, operationId: op() }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const note = await owner.notes.create({
      title: " x ",
      body: "x".repeat(10000),
      operationId: op(),
    });
    expect(note.title).toBe("x");
    expect(note.body.length).toBe(10000);
    // タイトルが空でもメモは作れる。
    const untitled = await owner.notes.create({
      title: "   ",
      body: "本文だけ",
      operationId: op(),
    });
    expect(untitled.title).toBe("");
    await expect(
      owner.notes.update({
        ...fields,
        id: note.id,
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("keeps a member's memo private from a project administrator", async () => {
    const note = await member.notes.create({ ...fields, operationId: op() });
    await expect(owner.notes.get({ id: note.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      owner.notes.update({
        ...fields,
        id: note.id,
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      owner.notes.convert({
        ...taskFields,
        noteId: note.id,
        noteVersion: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await member.notes.get({ id: note.id })).toMatchObject(fields);
  });
  it("retries creates, updates and deletes without duplicating changes", async () => {
    const input = { ...fields, operationId: op() };
    const note = await owner.notes.create(input);
    expect((await owner.notes.create(input)).id).toBe(note.id);
    await expect(member.notes.create(input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      owner.notes.create({ ...input, title: "different" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const update = {
      ...fields,
      body: "更新した内容",
      id: note.id,
      version: 1,
      operationId: op(),
    };
    expect((await owner.notes.update(update)).version).toBe(2);
    expect((await owner.notes.update(update)).version).toBe(2);
    const remove = { id: note.id, version: 2, operationId: op() };
    expect(await owner.notes.delete(remove)).toEqual({ deleted: true });
    expect(await owner.notes.delete(remove)).toEqual({ deleted: true });
    await expect(owner.notes.get({ id: note.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("keeps one winning edit and rejects a stale edit or delete", async () => {
    const note = await owner.notes.create({ ...fields, operationId: op() });
    const edits = await Promise.allSettled(
      ["first", "second"].map((body) =>
        owner.notes.update({
          ...fields,
          id: note.id,
          version: 1,
          body,
          operationId: op(),
        }),
      ),
    );
    expect(
      edits.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const current = await owner.notes.get({ id: note.id });
    expect(current.version).toBe(2);
    expect(["first", "second"]).toContain(current.body);
    await expect(
      owner.notes.delete({ id: note.id, version: 1, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await owner.notes.get({ id: note.id })).body).toBe(current.body);
  });
  it("paginates tied timestamps without duplicates and searches literal text", async () => {
    const stamp = "2026-09-01T00:00:00.000Z";
    await db.batch(
      Array.from({ length: NOTE_PAGE_SIZE + 3 }, (_, i) =>
        db
          .prepare(
            "INSERT INTO personal_notes(id,user_id,title,body,created_at,updated_at) VALUES(?,?,?,?,?,?)",
          )
          .bind(
            `paged-note-${String(i).padStart(3, "0")}`,
            "demo-member",
            "検索用メモ",
            `本文 ${i} %_`,
            stamp,
            stamp,
          ),
      ),
    );
    const first = await member.notes.list({ query: "検索用メモ" });
    expect(first.notes).toHaveLength(NOTE_PAGE_SIZE);
    expect(first.nextCursor).toBeTruthy();
    const last = await member.notes.list({
      query: "検索用メモ",
      cursor: first.nextCursor ?? undefined,
    });
    expect(last.notes).toHaveLength(3);
    expect(last.nextCursor).toBeNull();
    expect(
      new Set([...first.notes, ...last.notes].map((note) => note.id)).size,
    ).toBe(NOTE_PAGE_SIZE + 3);
    expect((await member.notes.list({ query: "%_" })).notes.length).toBe(
      NOTE_PAGE_SIZE,
    );
    expect((await owner.notes.list({ query: "検索用メモ" })).notes).toEqual([]);
  });
});

describe("note to task conversion", () => {
  it("creates one shared task, retains the private memo and binds operation IDs", async () => {
    const note = await owner.notes.create({ ...fields, operationId: op() });
    const input = {
      ...taskFields,
      noteId: note.id,
      noteVersion: note.version,
      operationId: op(),
    };
    const task = await owner.notes.convert(input);
    expect((await owner.notes.convert(input)).id).toBe(task.id);
    expect(
      (await owner.notes.convert({ ...input, operationId: op() })).id,
    ).toBe(task.id);
    await expect(
      owner.notes.convert({ ...input, title: "changed" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const saved = await owner.notes.get({ id: note.id });
    expect(saved).toMatchObject({
      body: fields.body,
      taskId: task.id,
      version: 2,
    });
    expect((await member.tasks.get({ id: task.id })).task.description).toBe(
      fields.body,
    );
    await expect(member.notes.get({ id: note.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await owner.notes.delete({
      id: saved.id,
      version: saved.version,
      operationId: op(),
    });
    expect((await member.tasks.get({ id: task.id })).task.title).toBe(
      taskFields.title,
    );
  });
  it("deduplicates simultaneous conversions with different operation IDs", async () => {
    const note = await owner.notes.create({ ...fields, operationId: op() });
    const results = await Promise.all([
      owner.notes.convert({
        ...taskFields,
        noteId: note.id,
        noteVersion: 1,
        operationId: op(),
      }),
      owner.notes.convert({
        ...taskFields,
        noteId: note.id,
        noteVersion: 1,
        operationId: op(),
      }),
    ]);
    expect(results[0].id).toBe(results[1].id);
    expect((await owner.notes.get({ id: note.id })).version).toBe(2);
  });
  it("rejects unauthorized destinations and stale contents without making a task", async () => {
    const note = await member.notes.create({ ...fields, operationId: op() });
    await expect(
      member.notes.convert({
        ...taskFields,
        projectId: "project-private",
        noteId: note.id,
        noteVersion: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      member.notes.convert({
        ...taskFields,
        assigneeId: "demo-outsider",
        noteId: note.id,
        noteVersion: 1,
        operationId: op(),
      }),
    ).rejects.toBeTruthy();
    await member.notes.update({
      ...fields,
      body: "変更後",
      id: note.id,
      version: 1,
      operationId: op(),
    });
    await expect(
      member.notes.convert({
        ...taskFields,
        noteId: note.id,
        noteVersion: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await member.notes.get({ id: note.id })).taskId).toBeNull();
  });
  it("rolls back a failed task insert and can retry the same operation safely", async () => {
    const note = await owner.notes.create({ ...fields, operationId: op() });
    const input = {
      ...taskFields,
      title: "FAIL NOTE TASK",
      noteId: note.id,
      noteVersion: 1,
      operationId: op(),
    };
    await db
      .prepare(
        "CREATE TRIGGER fail_note_task BEFORE INSERT ON tasks WHEN NEW.title='FAIL NOTE TASK' BEGIN SELECT RAISE(ABORT,'test storage failure'); END",
      )
      .run();
    await expect(owner.notes.convert(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect((await owner.notes.get({ id: note.id })).taskId).toBeNull();
    expect(
      await db
        .prepare("SELECT id FROM operations WHERE id=?")
        .bind(input.operationId)
        .first(),
    ).toBeNull();
    await db.prepare("DROP TRIGGER fail_note_task").run();
    expect((await owner.notes.convert(input)).id).toBeTruthy();
  });
  it("retains the note when a linked task is deleted", async () => {
    const note = await owner.notes.create({ ...fields, operationId: op() });
    const task = await owner.notes.convert({
      ...taskFields,
      noteId: note.id,
      noteVersion: 1,
      operationId: op(),
    });
    await owner.tasks.delete({ id: task.id, version: 1, operationId: op() });
    expect(await owner.notes.get({ id: note.id })).toMatchObject({
      taskId: null,
      body: fields.body,
    });
  });
});

describe("board statuses and note file output", () => {
  it("supports all, legacy single status, selected statuses and canonical order", () => {
    const view = viewSchema.parse({
      id: "board",
      title: "ボード",
      type: "board",
      width: 3,
    });
    expect(statusesForBoard(view)).toEqual(["todo", "in_progress", "done"]);
    expect(statusesForBoard({ ...view, status: "done" })).toEqual(["done"]);
    expect(
      statusesForBoard({ ...view, statuses: ["in_progress", "todo"] }),
    ).toEqual(["todo", "in_progress"]);
    expect(statusesForBoard({ ...view, status: "done", statuses: [] })).toEqual(
      ["todo", "in_progress", "done"],
    );
  });
  it("preserves Japanese and newlines in text, Markdown and JSON", () => {
    const note = {
      ...fields,
      createdAt: "2026-10-11T00:00:00.000Z",
      updatedAt: "2026-10-11T01:00:00.000Z",
      taskId: "private-task-id",
    };
    expect(noteExport(note, "txt").contents).toBe(
      `${fields.title}\n\n${fields.body}\n`,
    );
    expect(noteExport(note, "md").contents).toContain(`# ${fields.title}\n\n`);
    expect(JSON.parse(noteExport(note, "json").contents)).toEqual({
      ...fields,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    });
  });
  it("escapes HTML and prevents active content or external resource loading", () => {
    const file = noteExport(
      {
        title: '<img src="https://example.test">',
        body: "</pre><script>alert(1)</script>&'",
        createdAt: "",
        updatedAt: "",
      },
      "html",
    );
    expect(file.contents).toContain("&lt;script&gt;");
    expect(file.contents).not.toContain("<script>");
    expect(file.contents).not.toContain("<img src=");
    expect(file.contents).toContain("default-src 'none'");
  });
  it("sanitizes filenames and bounds them for mobile cache paths", () => {
    const note = {
      title: "../../:悪い名前\n",
      body: "",
      createdAt: "",
      updatedAt: "",
    };
    expect(noteExport(note, "txt").name).not.toMatch(/[\\/:\n]/);
    expect(noteExport({ ...note, title: "..." }, "txt").name).toBe("メモ.txt");
    expect(
      new TextEncoder().encode(
        noteExport({ ...note, title: "あ".repeat(200) }, "html").name,
      ).length,
    ).toBeLessThan(218);
  });
});
