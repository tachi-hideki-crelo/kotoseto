import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { isTaskVisible, type TaskFields } from "../packages/shared/src/index";

let mf: Miniflare, db: D1Database;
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
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-completion-tests",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const name of (await readdir("packages/db/migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${name}`, "utf8")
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
async function project() {
  const { id } = await client().projects.create({
    workspaceId: "workspace-main",
    name: "完了通知テスト",
    color: "#8b74c8",
    operationId: op(),
  });
  await db
    .prepare(
      "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
    )
    .bind(id)
    .run();
  return id;
}
async function projectSetting(
  projectId: string,
  enabled: boolean,
  user = "demo-owner",
) {
  const api = client(user);
  const { version } = await api.notifications.completionProject({ projectId });
  return api.notifications.saveCompletionProject({
    projectId,
    enabled,
    version,
    operationId: op(),
  });
}
async function taskSetting(
  taskId: string,
  enabled: boolean,
  user = "demo-owner",
) {
  const api = client(user);
  const { version } = await api.notifications.completionTask({ taskId });
  return api.notifications.saveCompletionTask({
    taskId,
    enabled,
    version,
    operationId: op(),
  });
}
async function create(
  projectId: string,
  fields: Partial<TaskFields> & {
    completionNotificationsEnabled?: boolean;
  } = {},
  user = "demo-owner",
) {
  return (
    await client(user).tasks.create({
      title: "完了通知のタスク",
      description: "保存した内容",
      status: "todo",
      priority: "high",
      assigneeId: null,
      dueDate: "2026-10-13",
      dueAt: null,
      attachmentIds: [],
      ...fields,
      projectId,
      operationId: op(),
    })
  ).id;
}
async function status(
  id: string,
  value: "todo" | "in_progress" | "done",
  user = "demo-owner",
) {
  const api = client(user);
  const { task } = await api.tasks.get({ id });
  return api.tasks.setStatus({
    id,
    status: value,
    version: task.version,
    operationId: op(),
  });
}
async function notices(taskId: string) {
  return (
    await db
      .prepare(
        "SELECT user_id AS userId,kind,title FROM notifications WHERE task_id=? AND kind='completion' ORDER BY created_at,id",
      )
      .bind(taskId)
      .all()
  ).results;
}
describe("personal completion preferences and delivery", () => {
  it("defaults off, links existing and new tasks to each member's own project setting, and preserves task overrides", async () => {
    const projectId = await project(),
      id = await create(projectId);
    const owner = client(),
      member = client("demo-member");
    expect(
      await owner.notifications.completionTask({ taskId: id }),
    ).toMatchObject({ enabled: false, inherited: true, version: 0 });
    await projectSetting(projectId, true);
    expect(
      await owner.notifications.completionTask({ taskId: id }),
    ).toMatchObject({ enabled: true, inherited: true });
    expect(
      await member.notifications.completionTask({ taskId: id }),
    ).toMatchObject({ enabled: false, inherited: true });
    expect(
      (await owner.snapshot()).projects.find((p) => p.id === projectId)
        ?.completionNotificationsEnabled,
    ).toBe(true);
    expect(
      (await member.snapshot()).projects.find((p) => p.id === projectId)
        ?.completionNotificationsEnabled,
    ).toBe(false);
    const inherited = await create(projectId);
    expect(
      await owner.notifications.completionTask({ taskId: inherited }),
    ).toMatchObject({ enabled: true, inherited: true });
    await taskSetting(id, true);
    await projectSetting(projectId, false);
    expect(
      await owner.notifications.completionTask({ taskId: id }),
    ).toMatchObject({ enabled: true, inherited: false });
    expect(
      await owner.notifications.completionTask({ taskId: inherited }),
    ).toMatchObject({ enabled: false, inherited: true });
    await taskSetting(inherited, false);
    await projectSetting(projectId, true);
    expect(
      await owner.notifications.completionTask({ taskId: inherited }),
    ).toMatchObject({ enabled: false, inherited: false });
  });
  it("initial task overrides apply only to its creator and do not alter other accounts", async () => {
    const projectId = await project();
    await projectSetting(projectId, true, "demo-member");
    const id = await create(
      projectId,
      { completionNotificationsEnabled: false },
      "demo-member",
    );
    expect(
      await client("demo-member").notifications.completionTask({ taskId: id }),
    ).toMatchObject({ enabled: false, inherited: false });
    expect(
      await client().notifications.completionTask({ taskId: id }),
    ).toMatchObject({ enabled: false, inherited: true });
    const enabled = await create(projectId, {
      completionNotificationsEnabled: true,
    });
    expect(
      await client().notifications.completionTask({ taskId: enabled }),
    ).toMatchObject({ enabled: true, inherited: false });
    expect(
      await client("demo-member").notifications.completionTask({
        taskId: enabled,
      }),
    ).toMatchObject({ enabled: true, inherited: true });
  });
  it("notifies only opted-in current members, excludes the actor and honors individual overrides", async () => {
    const projectId = await project(),
      id = await create(projectId);
    await projectSetting(projectId, true);
    await projectSetting(projectId, true, "demo-member");
    await status(id, "done");
    expect(await notices(id)).toEqual([
      {
        userId: "demo-member",
        kind: "completion",
        title: "立 秀樹さんが「完了通知のタスク」を完了しました",
      },
    ]);
    await status(id, "todo");
    await taskSetting(id, false, "demo-member");
    await status(id, "done");
    expect(await notices(id)).toHaveLength(1);
    await status(id, "todo");
    await projectSetting(projectId, false);
    await taskSetting(id, true);
    await status(id, "done", "demo-member");
    expect((await notices(id)).map((n) => n.userId)).toEqual([
      "demo-member",
      "demo-owner",
    ]);
  });
  it("records notices on detail edits too, never on edits to already completed tasks", async () => {
    const projectId = await project(),
      id = await create(projectId);
    await projectSetting(projectId, true, "demo-member");
    const { task } = await client().tasks.get({ id });
    const input = {
      ...task,
      id,
      status: "done" as const,
      attachmentIds: [],
      operationId: op(),
    };
    await client().tasks.update(input);
    await client().tasks.update(input);
    expect(await notices(id)).toHaveLength(1);
    await client().tasks.update({
      ...input,
      title: "変更後の名前",
      version: 2,
      operationId: op(),
    });
    await status(id, "done");
    expect(await notices(id)).toHaveLength(1);
    expect((await client().tasks.get({ id })).task.description).toBe(
      "保存した内容",
    );
  });
  it("deduplicates replay and concurrent completions, rejecting stale and changed-payload operations", async () => {
    const projectId = await project(),
      id = await create(projectId);
    await projectSetting(projectId, true, "demo-member");
    const input = {
      id,
      version: 1,
      status: "done" as const,
      operationId: op(),
    };
    const results = await Promise.allSettled([
      client().tasks.setStatus(input),
      client().tasks.setStatus({ ...input, operationId: op() }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await notices(id)).toHaveLength(1);
    if (results[0].status === "fulfilled") {
      expect(await client().tasks.setStatus(input)).toEqual(results[0].value);
      await expect(
        client().tasks.setStatus({ ...input, status: "todo" }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    await expect(
      client().tasks.setStatus({ ...input, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await notices(id)).toHaveLength(1);
  });
  it("rolls completion back when its notification cannot be stored", async () => {
    const projectId = await project(),
      id = await create(projectId);
    await projectSetting(projectId, true, "demo-member");
    await db
      .prepare(
        `CREATE TRIGGER fail_completion BEFORE INSERT ON notifications WHEN NEW.kind='completion' BEGIN SELECT RAISE(ABORT,'test failure'); END`,
      )
      .run();
    try {
      await expect(status(id, "done")).rejects.toMatchObject({
        code: "INTERNAL_SERVER_ERROR",
      });
      expect((await client().tasks.get({ id })).task).toMatchObject({
        status: "todo",
        version: 1,
        completedAt: null,
      });
      expect(await notices(id)).toHaveLength(0);
    } finally {
      await db.prepare("DROP TRIGGER fail_completion").run();
    }
    await status(id, "done");
    expect(await notices(id)).toHaveLength(1);
  });
  it("guards account/project access, validates input, and uses optimistic versions without altering tasks", async () => {
    const projectId = await project(),
      id = await create(projectId);
    const input = { projectId, enabled: true, version: 0, operationId: op() };
    await client().notifications.saveCompletionProject(input);
    expect(await client().notifications.saveCompletionProject(input)).toEqual({
      enabled: true,
      version: 1,
    });
    await expect(
      client().notifications.saveCompletionProject({
        ...input,
        enabled: false,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      client().notifications.saveCompletionProject({
        ...input,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      client("demo-outsider").notifications.completionTask({ taskId: id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client("demo-outsider").notifications.saveCompletionTask({
        taskId: id,
        enabled: true,
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client().notifications.saveCompletionTask({
        taskId: id,
        enabled: true,
        version: -1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await taskSetting(id, true, "demo-member");
    expect((await client().tasks.get({ id })).task.version).toBe(1);
    await client().projects.removeMember({
      projectId,
      userId: "demo-member",
      operationId: op(),
    });
    await expect(
      client("demo-member").notifications.completionTask({ taskId: id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await db
        .prepare(
          "SELECT * FROM task_completion_preferences WHERE task_id=? AND user_id='demo-member'",
        )
        .bind(id)
        .first(),
    ).toBeNull();
    await status(id, "done");
    expect(await notices(id)).toHaveLength(0);
  });
});
describe("calendar day completion visibility", () => {
  it("filters before counting and paging so hidden rows cannot consume pages", async () => {
    const projectId = await project();
    for (let i = 0; i < 54; i++) await create(projectId, { status: "done" });
    const active = await create(projectId),
      later = await create(projectId, { status: "in_progress" });
    const result = await client().tasks.forDay({
      date: "2026-10-13",
      projectId,
      completedTaskVisibility: "immediate",
    });
    expect(result.total).toBe(2);
    expect(result.tasks.map((t) => t.id).sort()).toEqual(
      [active, later].sort(),
    );
    expect(result.nextCursor).toBeNull();
    expect(
      (
        await client().tasks.forDay({
          date: "2026-10-13",
          projectId,
          completedTaskVisibility: "keep",
        })
      ).total,
    ).toBe(56);
  });
  it.each([
    ["7_days", "2026-10-06T04:05:06.789Z", "2026-10-13T04:05:06.789Z"],
    ["1_month", "2026-01-31T04:05:06.789Z", "2026-02-28T04:05:06.789Z"],
    ["1_month", "2026-01-30T15:05:06.789Z", "2026-02-27T15:05:06.789Z"],
    ["3_months", "2026-11-30T14:05:06.789Z", "2027-02-28T14:05:06.789Z"],
  ] as const)(
    "matches %s client visibility at month-end and exact millisecond boundaries",
    async (visibility, completedAt, expiresAt) => {
      const projectId = await project(),
        id = await create(projectId, { status: "done" });
      await db
        .prepare("UPDATE tasks SET completed_at=?,updated_at=? WHERE id=?")
        .bind(completedAt, completedAt, id)
        .run();
      const { task } = await client().tasks.get({ id });
      for (const delta of [-1, 0, 1]) {
        const at = new Date(Date.parse(expiresAt) + delta);
        const result = await client().tasks.forDay({
          date: "2026-10-13",
          projectId,
          completedTaskVisibility: visibility,
          at: at.toISOString(),
        });
        expect(isTaskVisible(task, visibility, at)).toBe(delta < 0);
        expect(result.total).toBe(delta < 0 ? 1 : 0);
        expect(result.tasks.length).toBe(result.total);
      }
    },
  );
});
