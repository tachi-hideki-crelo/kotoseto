import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanupDeletedFiles } from "../apps/server/src/file-deletions";
import { upload } from "../apps/server/src/files";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import type { Context, Env } from "../packages/api/src/context";
import {
  departureStatements,
  projectDeletionStatements,
  transferGuard,
} from "../packages/api/src/projects";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { tokyoDate } from "../packages/shared/src/index";

let mf: Miniflare, db: D1Database, env: Env;
const op = () => crypto.randomUUID();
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
const fields = {
  title: "共有するタスク",
  description: "説明",
  status: "todo" as const,
  priority: "none" as const,
  assigneeId: "demo-member",
  dueDate: null,
  dueAt: null,
  attachmentIds: [],
};
async function project(as = owner) {
  const { id } = await as.projects.create({
    workspaceId: "workspace-main",
    name: "削除と権限の検証",
    color: "#6686b0",
    operationId: op(),
  });
  if (as === owner)
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
      )
      .bind(id)
      .run();
  return id;
}
async function count(table: string, projectId: string) {
  return (
    await db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id=?`)
      .bind(projectId)
      .first<{ n: number }>()
  )?.n;
}
async function repeat(projectId: string, as = owner) {
  const result = await as.tasks.create({
    ...fields,
    projectId,
    dueDate: tokyoDate(),
    recurrence: { unit: "day", interval: 1, advanceDays: 2 },
    operationId: op(),
  });
  const series = (await as.recurringTasks.list({ projectId })).tasks[0];
  return { result, series };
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
      BETTER_AUTH_SECRET: "local-only-project-lifecycle-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  env = (await mf.getBindings()) as unknown as Env;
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
});
afterAll(async () => {
  await mf?.dispose();
});

describe("project lifecycle authorization and atomic deletion", () => {
  it("records the creator as host, including a project created by an invited workspace member", async () => {
    const id = await project(member);
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-owner','admin')",
      )
      .bind(id)
      .run();
    expect(
      (await member.snapshot()).projects.find((p) => p.id === id)?.hostId,
    ).toBe("demo-member");
    await expect(
      owner.projects.delete({ id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      owner.projects.removeMember({
        projectId: id,
        userId: "demo-member",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await count("project_members", id)).toBe(2);
    expect(
      await member.projects.delete({ id, operationId: op() }),
    ).toMatchObject({ deleted: true });
  });
  it("rejects unauthenticated, invited-member and unrelated-user deletion and expulsion", async () => {
    const id = await project();
    for (const other of [member, outsider]) {
      await expect(
        other.projects.delete({ id, operationId: op() }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        other.projects.removeMember({
          projectId: id,
          userId: "demo-owner",
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(
      client("logged-out").projects.delete({ id, operationId: op() }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await count("project_members", id)).toBe(2);
  });
  it("does not allow the host to leave or expel itself", async () => {
    const id = await project();
    await expect(
      owner.projects.leave({ projectId: id, operationId: op() }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      owner.projects.removeMember({
        projectId: id,
        userId: "demo-owner",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await count("project_members", id)).toBe(2);
  });
  it.each(["leave", "remove"] as const)(
    "%s revokes access, unassigns tasks, stops that member's schedules and supports exact retries",
    async (kind) => {
      const id = await project();
      const invitation = await owner.invitations.create({
        projectId: id,
        email: "member@example.test",
        operationId: op(),
      });
      const { series, result } = await repeat(id, member);
      const memberSnapshot = await member.snapshot();
      expect(memberSnapshot.projects.some((p) => p.id === id)).toBe(true);
      const input = { projectId: id, operationId: op() };
      const removeInput = { ...input, userId: "demo-member" };
      const run = () =>
        kind === "leave"
          ? member.projects.leave(input)
          : owner.projects.removeMember(removeInput);
      const completed = await run();
      expect(await run()).toEqual(completed);
      expect((await member.snapshot()).projects.some((p) => p.id === id)).toBe(
        false,
      );
      expect(
        (await owner.tasks.get({ id: result.id })).task.assigneeId,
      ).toBeNull();
      await expect(member.tasks.get({ id: result.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        member.recurringTasks.list({ projectId: id }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        (await owner.recurringTasks.list({ projectId: id })).tasks[0],
      ).toMatchObject({
        active: false,
        canRun: false,
        version: series.version + 1,
      });
      expect(await count("notifications", id)).toBe(0);
      expect(
        (
          await db
            .prepare("SELECT revoked FROM invitations WHERE id=?")
            .bind(invitation.id)
            .first()
        )?.revoked,
      ).toBe(1);
      await expect(
        member.invitations.accept({
          token: new URL(invitation.url).hash.slice(8),
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const fresh = await owner.invitations.create({
        projectId: id,
        email: "member@example.test",
        operationId: op(),
      });
      await member.invitations.accept({
        token: new URL(fresh.url).hash.slice(8),
        operationId: op(),
      });
      expect(
        (await owner.recurringTasks.list({ projectId: id })).tasks[0].active,
      ).toBe(false);
      expect(await count("tasks", id)).toBe(3);
    },
  );
  it("keeps the project and all shared data intact when any deletion statement fails", async () => {
    const id = await project();
    await repeat(id);
    const key = `projects/${id}/${op()}`;
    await env.FILES.put(key, new Uint8Array([1]));
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,'demo-owner','file.png','image/png',1,?,'hash',1,?)",
      )
      .bind(op(), id, key, new Date().toISOString())
      .run();
    await db
      .prepare(
        `CREATE TRIGGER fail_project_delete BEFORE DELETE ON projects WHEN OLD.id='${id}' BEGIN SELECT RAISE(ABORT,'fixture deletion failure'); END`,
      )
      .run();
    const input = { id, operationId: op() };
    await expect(owner.projects.delete(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(await count("tasks", id)).toBe(3);
    expect(await count("project_members", id)).toBe(2);
    expect(
      await db
        .prepare("SELECT object_key FROM file_deletions WHERE object_key=?")
        .bind(key)
        .first(),
    ).toBeNull();
    expect(await env.FILES.get(key)).not.toBeNull();
    expect(
      await db
        .prepare("SELECT id FROM operations WHERE id=?")
        .bind(input.operationId)
        .first(),
    ).toBeNull();
    await db.prepare("DROP TRIGGER fail_project_delete").run();
    await owner.projects.delete(input);
    expect(await count("tasks", id)).toBe(0);
    expect(await cleanupDeletedFiles(env)).toBe(1);
    expect(await env.FILES.get(key)).toBeNull();
  });
  it("deletes shared records atomically, preserves personal notes and other projects, and replays after the project is gone", async () => {
    const id = await project(),
      other = await project();
    const { result } = await repeat(id);
    const note = await owner.notes.create({
      title: "残す個人メモ",
      body: "private",
      operationId: op(),
    });
    await db
      .prepare("UPDATE personal_notes SET task_id=? WHERE id=?")
      .bind(result.id, note.id)
      .run();
    const message = await member.messages.create({
      projectId: id,
      body: "共有チャット",
      mentions: [],
      attachmentIds: [],
      operationId: op(),
    });
    await owner.messages.read({
      projectId: id,
      throughId: message.id,
    });
    await owner.widgets.configure({
      slot: 1,
      kind: "project",
      projectId: id,
      assignee: "all",
      period: "all",
      priority: "all",
    });
    await owner.invitations.create({
      projectId: id,
      email: "outsider@example.test",
      operationId: op(),
    });
    await owner.tasks.create({
      ...fields,
      projectId: other,
      operationId: op(),
    });
    const input = { id, operationId: op() };
    const results = await Promise.all([
      owner.projects.delete(input),
      owner.projects.delete(input),
    ]);
    expect(results[1]).toEqual(results[0]);
    expect(await owner.projects.delete(input)).toEqual(results[0]);
    for (const table of [
      "tasks",
      "messages",
      "recurring_tasks",
      "notifications",
      "invitations",
      "attachments",
      "project_members",
      "chat_read_states",
    ])
      expect(await count(table, id)).toBe(0);
    expect(await owner.notes.get({ id: note.id })).toMatchObject({
      body: "private",
      taskId: null,
    });
    expect(await count("tasks", other)).toBe(1);
    expect(
      (
        await db
          .prepare(
            "SELECT project_id FROM widget_slots WHERE user_id='demo-owner' AND slot=1",
          )
          .first()
      )?.project_id,
    ).toBeNull();
    await expect(member.projects.delete(input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      owner.projects.delete({ ...input, id: other }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
    ).toEqual([]);
  });
});

describe("recurring setting deletion", () => {
  it("deletes only the setting, keeps every task and prevents future generation", async () => {
    const id = await project();
    const { series } = await repeat(id);
    const before = (
      await db
        .prepare(
          "SELECT id,title,status,due_date,version FROM tasks WHERE project_id=? ORDER BY id",
        )
        .bind(id)
        .all()
    ).results;
    const input = { id: series.id, version: series.version, operationId: op() };
    await expect(outsider.recurringTasks.delete(input)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await member.recurringTasks.delete(input)).toMatchObject({
      deleted: true,
    });
    expect(await member.recurringTasks.delete(input)).toMatchObject({
      deleted: true,
    });
    expect((await owner.recurringTasks.list({ projectId: id })).tasks).toEqual(
      [],
    );
    expect(
      (
        await db
          .prepare(
            "SELECT id,title,status,due_date,version FROM tasks WHERE project_id=? ORDER BY id",
          )
          .bind(id)
          .all()
      ).results,
    ).toEqual(before);
    expect(
      (
        await db
          .prepare("SELECT recurring_task_id FROM tasks WHERE project_id=?")
          .bind(id)
          .all()
      ).results.every((row) => row.recurring_task_id === null),
    ).toBe(true);
    expect(await generateRecurringTasks(env, new Date("2090-01-01"))).toBe(0);
  });
  it("rejects stale versions and rolls back a failed setting deletion", async () => {
    const id = await project();
    const { series } = await repeat(id);
    const input = { id: series.id, version: series.version, operationId: op() };
    await expect(
      owner.recurringTasks.delete({ ...input, version: series.version + 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await db
      .prepare(
        "CREATE TRIGGER fail_repeat_delete BEFORE DELETE ON recurring_tasks BEGIN SELECT RAISE(ABORT,'fixture recurring failure'); END",
      )
      .run();
    await expect(owner.recurringTasks.delete(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect(await count("tasks", id)).toBe(3);
    expect(
      (await owner.recurringTasks.list({ projectId: id })).tasks,
    ).toHaveLength(1);
    await db.prepare("DROP TRIGGER fail_repeat_delete").run();
    await owner.recurringTasks.delete(input);
    expect(await count("tasks", id)).toBe(3);
  });
  it("cannot generate a new occurrence after a concurrent deletion commits", async () => {
    const id = await project();
    const { series } = await repeat(id);
    const fake = {
      ...env,
      DB: {
        prepare: env.DB.prepare.bind(env.DB),
        batch: async (statements: D1PreparedStatement[]) => {
          await owner.recurringTasks.delete({
            id: series.id,
            version: series.version,
            operationId: op(),
          });
          return env.DB.batch(statements);
        },
      },
    } as Env;
    expect(
      await generateRecurringTasks(
        fake,
        new Date(`${series.nextAddDate}T00:00:00+09:00`),
      ),
    ).toBe(0);
    expect(await count("tasks", id)).toBe(3);
  });
});

describe("durable file deletion and in-flight uploads", () => {
  it("retries failed R2 deletion, bounds a batch to 20 keys and retains keys after a DB failure", async () => {
    await db.prepare("DELETE FROM file_deletions").run();
    const keys = Array.from(
      { length: 25 },
      (_, i) => `projects/removed/file-${i}`,
    );
    for (const key of keys) await env.FILES.put(key, new Uint8Array([1]));
    await db.batch(
      keys.map((key) =>
        db
          .prepare(
            "INSERT INTO file_deletions(object_key,created_at) VALUES(?,?)",
          )
          .bind(key, new Date().toISOString()),
      ),
    );
    await expect(
      cleanupDeletedFiles({
        ...env,
        FILES: {
          delete: async () => {
            throw new Error("private fixture key must not leak");
          },
        } as unknown as R2Bucket,
      }),
    ).rejects.toThrow("FileDeletionCleanupFailed");
    expect(
      (await db.prepare("SELECT COUNT(*) AS n FROM file_deletions").first())?.n,
    ).toBe(25);
    await expect(
      cleanupDeletedFiles({
        ...env,
        DB: {
          prepare: env.DB.prepare.bind(env.DB),
          batch: async () => {
            throw new Error("storage failure");
          },
        } as unknown as D1Database,
      }),
    ).rejects.toThrow("FileDeletionCleanupFailed");
    expect(
      (await db.prepare("SELECT COUNT(*) AS n FROM file_deletions").first())?.n,
    ).toBe(25);
    expect(await cleanupDeletedFiles(env)).toBe(20);
    expect(await cleanupDeletedFiles(env)).toBe(5);
    expect(
      (await db.prepare("SELECT COUNT(*) AS n FROM file_deletions").first())?.n,
    ).toBe(0);
  });
  it("never removes an active unrelated attachment", async () => {
    const id = await project(),
      key = `projects/${id}/${op()}`;
    await env.FILES.put(key, new Uint8Array([1]));
    await db
      .prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,'demo-owner','live.png','image/png',1,?,'hash',1,?)",
      )
      .bind(op(), id, key, new Date().toISOString())
      .run();
    await db
      .prepare("INSERT INTO file_deletions(object_key,created_at) VALUES(?,?)")
      .bind(key, new Date().toISOString())
      .run();
    expect(await cleanupDeletedFiles(env)).toBe(0);
    expect(await env.FILES.get(key)).not.toBeNull();
    await db
      .prepare("DELETE FROM file_deletions WHERE object_key=?")
      .bind(key)
      .run();
  });
  it("requeues a late upload after project deletion even if its original metadata and queue entry are already gone", async () => {
    const projectId = await project(),
      fileId = op(),
      key = `projects/${projectId}/${fileId}`;
    const bytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
    ]);
    const request = new Request(`http://localhost/api/files/${projectId}`, {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        "X-Upload-Id": fileId,
        "X-File-Name": "late.png",
      },
      body: bytes,
    });
    const pending: Promise<unknown>[] = [];
    const ctx = {
      env: {
        ...env,
        FILES: {
          put: async (_key: string, data: Uint8Array) => {
            await owner.projects.delete({ id: projectId, operationId: op() });
            await cleanupDeletedFiles(env);
            await env.FILES.put(key, data);
          },
          delete: async () => {
            throw new Error("fixture R2 unavailable");
          },
        },
      },
      user: { id: "demo-owner", email: "owner@example.test" },
      request,
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as unknown as Context;
    await expect(upload(ctx, projectId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await env.FILES.get(key)).not.toBeNull();
    expect(
      await db
        .prepare("SELECT object_key FROM file_deletions WHERE object_key=?")
        .bind(key)
        .first(),
    ).not.toBeNull();
    expect(await cleanupDeletedFiles(env)).toBe(1);
    expect(await env.FILES.get(key)).toBeNull();
    await Promise.allSettled(pending);
  });
  it("preserves a finalized attachment when the DB commit response is lost", async () => {
    const projectId = await project(),
      fileId = op(),
      key = `projects/${projectId}/${fileId}`;
    const bytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
    ]);
    const faultingDb = {
      prepare(query: string) {
        const prepared = db.prepare(query);
        if (!query.startsWith("UPDATE attachments SET ready=1"))
          return prepared;
        return {
          bind(...values: unknown[]) {
            const bound = prepared.bind(...values);
            return {
              async run() {
                await bound.run();
                throw new Error("fixture response lost after commit");
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const request = new Request(`http://localhost/api/files/${projectId}`, {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        "X-Upload-Id": fileId,
        "X-File-Name": "committed.png",
      },
      body: bytes,
    });
    const ctx = {
      env: { ...env, DB: faultingDb },
      user: { id: "demo-owner", email: "owner@example.test" },
      request,
      waitUntil() {},
    } as unknown as Context;
    expect(await upload(ctx, projectId)).toMatchObject({ id: fileId });
    expect(await env.FILES.get(key)).not.toBeNull();
    expect(
      await db
        .prepare("SELECT ready FROM attachments WHERE id=?")
        .bind(fileId)
        .first(),
    ).toEqual({ ready: 1 });
    expect(
      await db
        .prepare("SELECT object_key FROM file_deletions WHERE object_key=?")
        .bind(key)
        .first(),
    ).toBeNull();
    await owner.projects.delete({ id: projectId, operationId: op() });
    expect(await cleanupDeletedFiles(env)).toBe(1);
    expect(await env.FILES.get(key)).toBeNull();
  });
});

describe("host transfer", () => {
  it("only the host can transfer, only to another member, and the old host stays admin", async () => {
    const id = await project();
    await expect(
      member.projects.transferHost({
        projectId: id,
        userId: "demo-member",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      owner.projects.transferHost({
        projectId: id,
        userId: "demo-outsider",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      owner.projects.transferHost({
        projectId: id,
        userId: "demo-owner",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 400 });
    const operationId = op();
    expect(
      await owner.projects.transferHost({
        projectId: id,
        userId: "demo-member",
        operationId,
      }),
    ).toEqual({ projectId: id, hostId: "demo-member" });
    expect(
      await owner.projects.transferHost({
        projectId: id,
        userId: "demo-member",
        operationId,
      }),
    ).toEqual({ projectId: id, hostId: "demo-member" });
    const roles = await db
      .prepare(
        "SELECT user_id AS u, role FROM project_members WHERE project_id=? ORDER BY user_id",
      )
      .bind(id)
      .all();
    expect(roles.results).toEqual([
      { u: "demo-member", role: "admin" },
      { u: "demo-owner", role: "admin" },
    ]);
    expect(
      (await member.snapshot()).projects.find((p) => p.id === id)?.hostId,
    ).toBe("demo-member");
    const notices = await db
      .prepare(
        "SELECT kind,title FROM notifications WHERE user_id='demo-member' AND event_key=?",
      )
      .bind(`host:${operationId}`)
      .all();
    expect(notices.results).toEqual([
      {
        kind: "host",
        title:
          "立 秀樹さんから、プロジェクト「削除と権限の検証」のホストを引き継ぎました",
      },
    ]);
    await expect(
      owner.projects.transferHost({
        projectId: id,
        userId: "demo-member",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("lets only the new host change the project settings after a transfer", async () => {
    const id = await project();
    const fields = {
      id,
      name: "譲渡後の名前",
      description: "",
      color: "#3b82f6",
    };
    await owner.projects.transferHost({
      projectId: id,
      userId: "demo-member",
      operationId: op(),
    });
    await expect(
      owner.projects.update({ ...fields, operationId: op() }),
    ).rejects.toMatchObject({ status: 403 });
    await member.projects.update({ ...fields, operationId: op() });
    expect(
      await db.prepare("SELECT name FROM projects WHERE id=?").bind(id).first(),
    ).toEqual({ name: "譲渡後の名前" });
  });
  it("names the previous host by display name in the notice", async () => {
    const id = await project();
    await db
      .prepare(
        "INSERT INTO user_profiles(user_id,name,updated_at) VALUES('demo-owner','表示名の秀樹',?)",
      )
      .bind(new Date().toISOString())
      .run();
    try {
      const operationId = op();
      await owner.projects.transferHost({
        projectId: id,
        userId: "demo-member",
        operationId,
      });
      expect(
        await db
          .prepare("SELECT title FROM notifications WHERE event_key=?")
          .bind(`host:${operationId}`)
          .first(),
      ).toEqual({
        title:
          "表示名の秀樹さんから、プロジェクト「削除と権限の検証」のホストを引き継ぎました",
      });
    } finally {
      await db
        .prepare("DELETE FROM user_profiles WHERE user_id='demo-owner'")
        .run();
    }
  });
  it("its batch guard no longer holds once the target has left", async () => {
    // transferGuard is evaluated inside the batch; a target that left between
    // the pre-check and the batch makes it 0.
    const id = await project();
    const guard = transferGuard(
      { env: { DB: db }, user: { id: "demo-owner" } } as unknown as Context,
      id,
      "demo-member",
    );
    expect(
      await db
        .prepare(`SELECT (${guard.query}) AS ok`)
        .bind(...guard.values)
        .first(),
    ).toEqual({ ok: 1 });
    await db
      .prepare(
        "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
      )
      .bind(id)
      .run();
    expect(
      await db
        .prepare(`SELECT (${guard.query}) AS ok`)
        .bind(...guard.values)
        .first(),
    ).toEqual({ ok: 0 });
  });
  it("runs deletion and departure over a long list of projects in one batch", async () => {
    const ctx = {
      env: { DB: db },
      user: { id: "demo-owner" },
    } as unknown as Context;
    const [a, b, kept] = [await project(), await project(), await project()];
    for (const projectId of [a, b, kept])
      await owner.tasks.create({ ...fields, projectId, operationId: op() });
    // 150 ids would blow D1's 100-bind limit if they were bound one by one.
    const ids = [
      a,
      ...Array.from({ length: 148 }, () => crypto.randomUUID()),
      b,
    ];
    const departure = departureStatements(ctx, ids, "demo-member");
    // The first statement is the one atomic() reads changes() from.
    const [first] = await db.batch(departure);
    expect(first?.meta.changes).toBe(2);
    expect(await count("project_members", a)).toBe(1);
    expect(await count("project_members", b)).toBe(1);
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM tasks WHERE project_id IN (?,?,?) AND assignee_id='demo-member'",
        )
        .bind(a, b, kept)
        .first(),
    ).toEqual({ n: 1 });
    expect(
      (await db.batch(departureStatements(ctx, [a], "demo-member")))[0]?.meta
        .changes,
    ).toBe(0);
    await db.batch(
      projectDeletionStatements(ctx, ids, new Date().toISOString()),
    );
    for (const table of ["projects", "tasks", "project_members"])
      for (const projectId of [a, b])
        expect(
          await db
            .prepare(
              `SELECT COUNT(*) AS n FROM ${table} WHERE ${table === "projects" ? "id" : "project_id"}=?`,
            )
            .bind(projectId)
            .first(),
        ).toEqual({ n: 0 });
    expect(await count("tasks", kept)).toBe(1);
    expect(await count("project_members", kept)).toBe(2);
  });
});
