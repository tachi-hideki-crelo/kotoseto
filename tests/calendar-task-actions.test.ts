import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  type TaskFields,
  type ViewConfig,
} from "../packages/shared/src/index";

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
      BETTER_AUTH_SECRET: "local-only-calendar-action-tests",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const name of (await readdir("packages/db/migrations"))
    .filter((name) => name.endsWith(".sql"))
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
  return (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "日別タスクの検証",
      color: "#8b74c8",
      description: "",
      emoji: "🎨",
      operationId: op(),
    })
  ).id;
}
async function create(projectId: string, fields: Partial<TaskFields> = {}) {
  return (
    await client().tasks.create({
      title: "日別タスク",
      description: "入力した内容を保持する",
      status: "todo",
      priority: "high",
      assigneeId: "demo-owner",
      dueDate: "2026-10-11",
      dueAt: null,
      attachmentIds: [],
      ...fields,
      projectId,
      operationId: op(),
    })
  ).id;
}
describe("status-only task completion", () => {
  it("preserves attachments and other fields, safely replays and renews retention only after reopening", async () => {
    const projectId = await project(),
      id = await create(projectId);
    const attachmentId = op();
    await db.batch([
      db
        .prepare(
          "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES(?,?,?,'a.png','image/png',1,?,'test',1,?)",
        )
        .bind(
          attachmentId,
          projectId,
          "demo-owner",
          attachmentId,
          new Date().toISOString(),
        ),
      db
        .prepare(
          "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES(?,'task',?)",
        )
        .bind(attachmentId, id),
    ]);
    const before = await client().tasks.get({ id });
    const input = {
      id,
      version: 1,
      status: "done" as const,
      operationId: op(),
    };
    const result = await client().tasks.setStatus(input);
    expect(result.version).toBe(2);
    expect(await client().tasks.setStatus(input)).toEqual(result);
    const done = await client().tasks.get({ id });
    expect(done.task).toMatchObject({
      ...before.task,
      status: "done",
      version: 2,
      completedAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(done.attachments.map((item) => item.id)).toEqual([attachmentId]);
    const completeTime = done.task.completedAt;
    await client().tasks.setStatus({
      id,
      version: 2,
      status: "done",
      operationId: op(),
    });
    expect((await client().tasks.get({ id })).task.completedAt).toBe(
      completeTime,
    );
    await client().tasks.setStatus({
      id,
      version: 3,
      status: "in_progress",
      operationId: op(),
    });
    expect((await client().tasks.get({ id })).task.completedAt).toBeNull();
    await db
      .prepare(
        "UPDATE tasks SET updated_at='2025-01-01T00:00:00.000Z' WHERE id=?",
      )
      .bind(id)
      .run();
    await client().tasks.setStatus({
      id,
      version: 4,
      status: "done",
      operationId: op(),
    });
    expect((await client().tasks.get({ id })).task.completedAt).not.toBe(
      "2025-01-01T00:00:00.000Z",
    );
    expect((await client().tasks.get({ id })).attachments).toHaveLength(1);
  });
  it("rejects stale versions, concurrent updates, replay payload changes and nonmembers", async () => {
    const id = await create(await project());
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
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected")[0],
    ).toMatchObject({ reason: { code: "CONFLICT" } });
    const fulfilledInput = results[0].status === "fulfilled" ? input : null;
    if (fulfilledInput)
      await expect(
        client().tasks.setStatus({ ...input, status: "todo" }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      client("demo-outsider").tasks.setStatus({
        id,
        version: 2,
        status: "todo",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client().tasks.setStatus({
        id,
        version: 1,
        status: "todo",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await client().tasks.get({ id })).task).toMatchObject({
      version: 2,
      status: "done",
    });
  });
});
describe("day task pagination and project colors/emojis", () => {
  it("includes every Japan date in a period, including mixed endpoints and start-only tasks", async () => {
    const projectId = await project();
    const dateOnly = await create(projectId, {
      startDate: "2026-10-09",
      startAt: null,
      dueDate: "2026-10-13",
    });
    const timed = await create(projectId, {
      startDate: null,
      startAt: "2026-10-10T15:00:30.500Z",
      dueDate: null,
      dueAt: "2026-10-12T14:59:59.999Z",
    });
    const mixed = await create(projectId, {
      startDate: null,
      startAt: "2026-10-09T15:00:00Z",
      dueDate: "2026-10-12",
    });
    const startOnly = await create(projectId, {
      startDate: "2026-10-11",
      startAt: null,
      dueDate: null,
      dueAt: null,
    });
    const ids = async (date: string) =>
      (await client().tasks.forDay({ date, projectId })).tasks
        .map((t) => t.id)
        .sort();
    expect(await ids("2026-10-08")).toEqual([]);
    expect(await ids("2026-10-09")).toEqual([dateOnly]);
    expect(await ids("2026-10-10")).toEqual([dateOnly, mixed].sort());
    expect(await ids("2026-10-11")).toEqual(
      [dateOnly, timed, mixed, startOnly].sort(),
    );
    expect(await ids("2026-10-12")).toEqual([dateOnly, timed, mixed].sort());
    expect(await ids("2026-10-13")).toEqual([dateOnly]);
    expect(await ids("2026-10-14")).toEqual([]);
    await expect(
      client("demo-outsider").tasks.forDay({ date: "2026-10-11", projectId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("uses the deadline for period filters when opening an interior date of a bar", async () => {
    const projectId = await project();
    const today = await create(projectId, {
      startDate: "2026-10-09",
      startAt: null,
      dueDate: "2026-10-11",
    });
    const nextWeek = await create(projectId, {
      startDate: "2026-10-09",
      startAt: null,
      dueDate: "2026-10-13",
    });
    await create(projectId, {
      startDate: "2026-10-09",
      startAt: null,
      dueDate: "2026-10-20",
    });
    const all = (await client().tasks.forDay({ date: "2026-10-09", projectId }))
      .tasks;
    for (const periods of [["today"], ["week"]] as const) {
      const view: ViewConfig = {
        ...DEFAULT_LAYOUT.views[0],
        projectIds: [projectId],
        periods: [...periods],
      };
      const result = await client().tasks.forDay({
        date: "2026-10-09",
        projectId,
        view,
        at: "2026-10-11T02:00:00Z",
      });
      expect(result.tasks.map((t) => t.id).sort()).toEqual(
        filterTasks(all, view, "demo-owner", new Date("2026-10-11T02:00:00Z"))
          .map((t) => t.id)
          .sort(),
      );
      expect(result.tasks.map((t) => t.id).sort()).toEqual(
        periods[0] === "today" ? [today] : [today, nextWeek].sort(),
      );
    }
  });
  it("selects both deadline types by Japan date and excludes foreign projects", async () => {
    const projectId = await project();
    const dateOnly = await create(projectId),
      first = await create(projectId, {
        dueDate: null,
        dueAt: "2026-10-10T15:00:00Z",
      }),
      last = await create(projectId, {
        dueDate: null,
        dueAt: "2026-10-11T14:59:59Z",
      });
    await create(projectId, { dueDate: null, dueAt: "2026-10-10T14:59:59Z" });
    await create(projectId, { dueDate: null, dueAt: "2026-10-11T15:00:00Z" });
    await db
      .prepare(
        "INSERT INTO tasks(id,project_id,title,status,priority,created_at,updated_at,due_date) VALUES(?,'project-private','Secret','todo','none',?,?,'2026-10-11')",
      )
      .bind(op(), new Date().toISOString(), new Date().toISOString())
      .run();
    const result = await client().tasks.forDay({
      date: "2026-10-11",
      projectId,
    });
    expect(result.total).toBe(3);
    expect(result.tasks.map((task) => task.id).sort()).toEqual(
      [dateOnly, first, last].sort(),
    );
    expect(
      (await client().tasks.forDay({ date: "2026-10-11" })).tasks.some(
        (task) => task.projectId === "project-private",
      ),
    ).toBe(false);
    await expect(
      client("demo-outsider").tasks.forDay({ date: "2026-10-11", projectId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      (
        await client().tasks.forDay({
          date: "2026-10-11",
          view: { ...DEFAULT_LAYOUT.views[0], projectIds: ["project-private"] },
        })
      ).total,
    ).toBe(0);
  });
  it("matches shared multi-select filtering, including named members, literal search and timed overdue", async () => {
    const projectId = await project();
    const ids = [
      await create(projectId),
      await create(projectId, { assigneeId: null, priority: "medium" }),
      await create(projectId, {
        dueDate: null,
        dueAt: "2026-10-11T01:00:00Z",
        status: "in_progress",
        priority: "medium",
      }),
      await create(projectId, { status: "done" }),
      await create(projectId, { priority: "low" }),
    ];
    const all = (await client().tasks.forDay({ date: "2026-10-11", projectId }))
      .tasks;
    const view: ViewConfig = {
      ...DEFAULT_LAYOUT.views[0],
      projectIds: [projectId, "project-private"],
      statuses: ["todo", "in_progress"],
      assignees: ["user:demo-owner", "unassigned"],
      priorities: ["high", "medium"],
      periods: ["today", "overdue"],
    };
    const at = "2026-10-11T02:00:00Z";
    const result = await client().tasks.forDay({
      date: "2026-10-11",
      view,
      at,
    });
    expect(result.tasks.map((task) => task.id).sort()).toEqual(
      ids.slice(0, 3).sort(),
    );
    expect(result.tasks.map((task) => task.id).sort()).toEqual(
      filterTasks(all, view, "demo-owner", new Date(at))
        .map((task) => task.id)
        .sort(),
    );
    expect(
      (
        await client().tasks.forDay({
          date: "2026-10-11",
          projectId,
          view: { ...view, periods: ["overdue"] },
          at,
        })
      ).tasks.map((task) => task.id),
    ).toEqual([ids[2]]);
    expect(
      (
        await client().tasks.forDay({
          date: "2026-10-11",
          projectId,
          query: "' OR 1=1 --",
        })
      ).total,
    ).toBe(0);
    expect(
      (
        await client().tasks.forDay({
          date: "2026-10-11",
          projectId,
          query: "入力した内容",
        })
      ).total,
    ).toBe(5);
    expect(
      (
        await client().tasks.forDay({
          date: "2026-10-11",
          projectId,
          mine: true,
        })
      ).total,
    ).toBe(4);
    await expect(
      client().tasks.forDay({ date: "2026-02-29" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("pages more than 50 tasks with tied update timestamps without gaps or duplicates", async () => {
    const projectId = await project(),
      prefix = op(),
      updated = "2026-10-11T00:00:00.000Z";
    await db.batch(
      Array.from({ length: 57 }, (_, index) =>
        db
          .prepare(
            "INSERT INTO tasks(id,project_id,title,status,priority,created_at,updated_at,due_date) VALUES(?,?,?,'todo','none',?,?,'2026-10-11')",
          )
          .bind(
            `${prefix}-${String(index).padStart(2, "0")}`,
            projectId,
            String(index),
            updated,
            updated,
          ),
      ),
    );
    const first = await client().tasks.forDay({
      date: "2026-10-11",
      projectId,
    });
    expect(first.tasks).toHaveLength(50);
    expect(first.total).toBe(57);
    expect(first.nextCursor).not.toBeNull();
    if (!first.nextCursor) throw new Error("Expected a second day page");
    const second = await client().tasks.forDay({
      date: "2026-10-11",
      projectId,
      cursor: {
        ...first.nextCursor,
        updatedAt: first.nextCursor.updatedAt.replace("Z", "+00:00"),
      },
    });
    expect(second.tasks).toHaveLength(7);
    expect(second.nextCursor).toBeNull();
    expect(second.total).toBe(57);
    expect(
      new Set([...first.tasks, ...second.tasks].map((task) => task.id)).size,
    ).toBe(57);
  });
  it("validates emojis, enforces admin rights, and preserves emojis for older clients", async () => {
    const projectId = await project();
    const fields = {
      id: projectId,
      name: "絵文字プロジェクト",
      description: "",
      color: "#62866b",
    };
    expect(
      (await client().snapshot()).projects.find(
        (project) => project.id === projectId,
      )?.emoji,
    ).toBe("🎨");
    await client().projects.update({ ...fields, operationId: op() });
    expect(
      (await client().snapshot()).projects.find(
        (project) => project.id === projectId,
      )?.emoji,
    ).toBe("🎨");
    await client().projects.update({
      ...fields,
      emoji: "🚀",
      operationId: op(),
    });
    await expect(
      client("demo-outsider").projects.update({
        ...fields,
        emoji: "☕",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client("demo-member").projects.update({
        ...fields,
        id: "project-web",
        emoji: "☕",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      client().projects.update({
        ...fields,
        emoji: "<script>" as "🎨",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (await client().snapshot()).projects.find(
        (project) => project.id === projectId,
      ),
    ).toMatchObject({ emoji: "🚀", color: "#62866b" });
    await client().projects.update({
      ...fields,
      emoji: null,
      operationId: op(),
    });
    expect(
      (await client().snapshot()).projects.find(
        (project) => project.id === projectId,
      )?.emoji,
    ).toBeNull();
  });
});
describe("saved multi-select view compatibility", () => {
  it("supports full card orders while keeping payload limits on layouts and other RPCs", async () => {
    const api = client(),
      before = await api.snapshot();
    const taskOrder = Array.from({ length: 2000 }, () => crypto.randomUUID());
    const views: ViewConfig[] = Array.from({ length: 12 }, (_, i) => ({
      ...DEFAULT_LAYOUT.views[0],
      id: `large-cards-${i}`,
      type: "cards",
      taskOrder,
    }));
    const layout = { ...before.layout, views };
    expect(
      new TextEncoder().encode(JSON.stringify(layout)).length,
    ).toBeGreaterThan(64 * 1024);
    await api.layout.save({
      workspaceId: "workspace-main",
      layout,
      version: before.layoutVersion,
      operationId: op(),
    });
    const saved = await api.snapshot();
    expect(saved.layout.views).toEqual(views);
    for (const [path, length] of [
      ["layout/save", 1024 * 1024 + 1],
      ["tasks/create", 64 * 1024 + 1],
    ] as const) {
      const response = await mf.dispatchFetch(
        `http://localhost/api/rpc/${path}`,
        {
          method: "POST",
          headers: {
            Cookie: "taskroom_dev=demo-owner",
            "Content-Type": "application/json",
          },
          body: " ".repeat(length),
        },
      );
      expect(response.status).toBe(413);
    }
    await api.layout.save({
      workspaceId: "workspace-main",
      layout: before.layout,
      version: saved.layoutVersion,
      operationId: op(),
    });
  });
  it("persists personal card orders, preserves them for older clients and clears them on explicit sorting", async () => {
    const api = client(),
      before = await api.snapshot(),
      memberBefore = await client("demo-member").snapshot();
    const view: ViewConfig = {
      ...DEFAULT_LAYOUT.views[0],
      type: "cards",
      taskOrder: ["task-design", "task-copy"],
    };
    const save = async (next: ViewConfig) => {
      const current = await api.snapshot();
      await api.layout.save({
        workspaceId: "workspace-main",
        version: current.layoutVersion,
        layout: { ...before.layout, views: [next] },
        operationId: op(),
      });
      return api.snapshot();
    };
    const first = await save(view);
    expect(first.layout.views[0].taskOrder).toEqual(view.taskOrder);
    expect((await client("demo-member").snapshot()).layout).toEqual(
      memberBefore.layout,
    );
    const { taskOrder: _order, ...legacy } = view;
    expect(
      (await save({ ...legacy, width: 2 })).layout.views[0].taskOrder,
    ).toEqual(view.taskOrder);
    expect(
      (await save({ ...legacy, sort: "priority" })).layout.views[0].taskOrder,
    ).toBeUndefined();
    await save(view);
    expect(
      (await save({ ...view, taskOrder: [] })).layout.views[0].taskOrder,
    ).toEqual([]);
    await save(view);
    expect(
      (await save({ ...legacy, type: "list" })).layout.views[0].taskOrder,
    ).toBeUndefined();
    const current = await api.snapshot();
    await expect(
      api.layout.save({
        workspaceId: "workspace-main",
        version: current.layoutVersion,
        layout: {
          ...current.layout,
          views: [{ ...view, taskOrder: ["same", "same"] }],
        },
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await api.snapshot()).layout).toEqual(current.layout);
    await expect(
      client("demo-outsider").layout.save({
        workspaceId: "workspace-main",
        version: 0,
        layout: current.layout,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("synchronizes selections while preserving them when older clients save other settings", async () => {
    const api = client(),
      snapshot = await api.snapshot();
    const view: ViewConfig = {
      ...DEFAULT_LAYOUT.views[0],
      projectIds: ["project-web", "project-brand"],
      statuses: ["todo", "in_progress"],
      assignees: ["me", "unassigned"],
      priorities: ["medium", "high"],
      periods: ["today", "overdue"],
    };
    const layout = { ...DEFAULT_LAYOUT, views: [view] };
    await api.layout.save({
      workspaceId: "workspace-main",
      version: snapshot.layoutVersion,
      layout,
      operationId: op(),
    });
    const saved = await api.snapshot();
    expect(saved.layout.views[0]).toEqual(view);
    expect(
      (await client("demo-member").snapshot()).layout.views[0].statuses,
    ).toBeUndefined();
    const {
      projectIds: _projectIds,
      statuses: _statuses,
      assignees: _assignees,
      priorities: _priorities,
      periods: _periods,
      ...legacy
    } = view;
    await api.layout.save({
      workspaceId: "workspace-main",
      version: saved.layoutVersion,
      layout: { ...layout, theme: "dark", views: [legacy] },
      operationId: op(),
    });
    const theme = await api.snapshot();
    expect(theme.layout.views[0]).toEqual(view);
    expect(theme.layout.theme).toBe("dark");
    await api.layout.save({
      workspaceId: "workspace-main",
      version: theme.layoutVersion,
      layout: { ...layout, views: [{ ...legacy, status: "done" }] },
      operationId: op(),
    });
    const changed = await api.snapshot();
    expect(changed.layout.views[0].statuses).toBeUndefined();
    expect(changed.layout.views[0].status).toBe("done");
    expect(changed.layout.views[0].projectIds).toEqual(view.projectIds);
  });
});

describe("start date persistence and compatibility", () => {
  it("creates periods, preserves starts on legacy edits and status changes, and allows explicit clearing", async () => {
    const id = await create(await project(), {
      startDate: "2026-10-09",
      startAt: null,
    });
    const before = (await client().tasks.get({ id })).task;
    expect(before).toMatchObject({
      startDate: "2026-10-09",
      startAt: null,
      version: 1,
    });
    const { startDate: _startDate, startAt: _startAt, ...legacy } = before;
    await client().tasks.update({
      ...legacy,
      title: "旧アプリの編集",
      attachmentIds: [],
      operationId: op(),
    });
    expect((await client().tasks.get({ id })).task).toMatchObject({
      startDate: "2026-10-09",
      startAt: null,
      version: 2,
    });
    await client().tasks.setStatus({
      id,
      version: 2,
      status: "done",
      operationId: op(),
    });
    const done = (await client().tasks.get({ id })).task;
    expect(done.startDate).toBe("2026-10-09");
    expect(
      (
        await client().tasks.history({ projectId: before.projectId })
      ).tasks.find((task) => task.id === id)?.startDate,
    ).toBe("2026-10-09");
    expect(
      (await client().snapshot()).tasks.find((task) => task.id === id)
        ?.startDate,
    ).toBe("2026-10-09");
    await client().tasks.update({
      ...done,
      startDate: null,
      startAt: null,
      attachmentIds: [],
      operationId: op(),
    });
    expect((await client().tasks.get({ id })).task).toMatchObject({
      startDate: null,
      startAt: null,
    });
  });
  it("rejects invalid ranges, unauthorized writes and version races without partial changes", async () => {
    const id = await create(await project(), {
      startDate: null,
      startAt: "2026-10-10T15:00:00Z",
    });
    const before = (await client().tasks.get({ id })).task;
    const input = { ...before, attachmentIds: [], operationId: op() };
    await expect(
      client().tasks.update({ ...input, dueDate: "2026-10-10" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { startDate: _startDate, startAt: _startAt, ...legacy } = input;
    await expect(
      client().tasks.update({ ...legacy, dueDate: "2026-10-10" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client("demo-outsider").tasks.update({
        ...input,
        startAt: null,
        startDate: "2026-10-09",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await client().tasks.get({ id })).task).toEqual(before);
    const results = await Promise.allSettled([
      client().tasks.update({ ...input, title: "同時変更1" }),
      client().tasks.update({
        ...input,
        title: "同時変更2",
        operationId: op(),
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.find((result) => result.status === "rejected"),
    ).toMatchObject({ reason: { code: "CONFLICT" } });
    expect((await client().tasks.get({ id })).task.startAt).toBe(
      before.startAt,
    );
    await expect(
      client().tasks.create({
        ...input,
        sourceMessageId: undefined,
        projectId: before.projectId,
        startAt: "2026-10-11T15:00:00Z",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("saves timelines as a personal view without changing other members' layouts", async () => {
    const snapshot = await client().snapshot();
    const view: ViewConfig = {
      ...DEFAULT_LAYOUT.views[0],
      id: op(),
      title: "期間の表示",
      type: "timeline",
      projectIds: ["project-web", "project-brand"],
    };
    await client().layout.save({
      workspaceId: "workspace-main",
      version: snapshot.layoutVersion,
      layout: { ...snapshot.layout, views: [...snapshot.layout.views, view] },
      operationId: op(),
    });
    expect((await client().snapshot()).layout.views.at(-1)).toEqual(view);
    expect(
      (await client("demo-member").snapshot()).layout.views.some(
        (view) => view.type === "timeline",
      ),
    ).toBe(false);
  });
});
