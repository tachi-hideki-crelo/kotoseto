import { readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanupCompletedTasks,
  dailyMaintenance,
} from "../apps/server/src/jobs";
import type { Env } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { taskExpirySql } from "../packages/db/src/task-retention";
import {
  completedTaskExpiresAt,
  summarizeTasks,
} from "../packages/shared/src/index";

let mf: Miniflare;
let db: D1Database;
let cleanupDb: D1Database;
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
    d1Databases: ["DB", "CLEANUP_DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-completed-history-test-secret",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  cleanupDb = (await mf.getD1Database("CLEANUP_DB")) as unknown as D1Database;
  for (const database of [db, cleanupDb]) {
    for (const name of [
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
      "0029_plans",
      "0033_task_categories",
    ]) {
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
    const seed = await readFile("scripts/seed.sql", "utf8");
    for (const statement of seed
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await database.prepare(statement).run();
  }
});
afterAll(async () => {
  await mf?.dispose();
});

async function project() {
  const result = await client().projects.create({
    workspaceId: "workspace-main",
    name: "完了履歴の検証",
    description: "",
    color: "#725bd4",
    operationId: op(),
  });
  return result.id;
}
function insertTask(
  database: D1Database,
  id: string,
  completed: string | null,
  status = "done",
  projectId = "project-web",
  updated = completed ?? "2024-01-01T00:00:00.000Z",
) {
  return database
    .prepare(
      "INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,created_at,updated_at,completed_at) VALUES(?,?,?,'',?,'none','demo-owner',?,?,?)",
    )
    .bind(id, projectId, id, status, updated, updated, completed);
}

describe("completed history and totals", () => {
  it("counts and pages status cards beyond the snapshot limit while enforcing project/mine/access scopes", async () => {
    const projectId = await project();
    const foreignProjectId = await project();
    const prefix = op();
    try {
      await db.batch([
        ...Array.from({ length: 2007 }, (_, index) =>
          insertTask(
            db,
            `${prefix}-todo-${String(index).padStart(4, "0")}`,
            null,
            "todo",
            projectId,
          ),
        ),
        ...Array.from({ length: 53 }, (_, index) =>
          insertTask(
            db,
            `${prefix}-working-${String(index).padStart(4, "0")}`,
            null,
            "in_progress",
            projectId,
          ),
        ),
        insertTask(
          db,
          `${prefix}-done`,
          new Date().toISOString(),
          "done",
          projectId,
        ),
        insertTask(
          db,
          `${prefix}-foreign`,
          null,
          "in_progress",
          foreignProjectId,
        ),
      ]);
      await db
        .prepare("UPDATE tasks SET assignee_id=NULL WHERE id=?")
        .bind(`${prefix}-working-0000`)
        .run();
      const data = await client().snapshot({
        completedHistory: true,
        summaryCardsVersion: 2,
      });
      expect(
        data.tasks.filter((task) => task.projectId === projectId).length,
      ).toBeLessThan(2061);
      expect(data.taskSummaries?.projects[projectId]).toMatchObject({
        all: { all: 2061, todo: 2007, in_progress: 53, completed: 1 },
        mine: { all: 2060, todo: 2007, in_progress: 52, completed: 1 },
      });
      for (const card of ["todo", "in_progress"] as const) {
        const ids: string[] = [];
        let cursor: { updatedAt: string; id: string } | undefined;
        do {
          const page = await client().tasks.summaryDetails({
            projectId,
            card,
            cursor,
          });
          expect(page.total).toBe(card === "todo" ? 2007 : 53);
          expect(page.tasks.length).toBeLessThanOrEqual(50);
          expect(
            page.tasks.every(
              (task) => task.status === card && task.projectId === projectId,
            ),
          ).toBe(true);
          ids.push(...page.tasks.map((task) => task.id));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(new Set(ids).size).toBe(card === "todo" ? 2007 : 53);
        const own = await client().tasks.summaryDetails({
          projectId,
          mine: true,
          card,
        });
        expect(own.total).toBe(card === "todo" ? 2007 : 52);
        expect(
          own.tasks.every((task) => task.assigneeId === "demo-owner"),
        ).toBe(true);
        await expect(
          client("demo-member").tasks.summaryDetails({ projectId, card }),
        ).rejects.toMatchObject({ status: 403 });
        const member = await client("demo-member").tasks.summaryDetails({
          card,
        });
        expect(
          member.tasks.some(
            (task) =>
              task.projectId === projectId ||
              task.projectId === foreignProjectId,
          ),
        ).toBe(false);
      }
      const working = await client().tasks.get({
        id: `${prefix}-working-0001`,
      });
      await client().tasks.setStatus({
        id: working.task.id,
        version: working.task.version,
        status: "done",
        operationId: op(),
      });
      expect(await client().tasks.summary({ projectId })).toMatchObject({
        todo: 2007,
        in_progress: 52,
        completed: 2,
      });
      expect(
        (
          await client().tasks.summaryDetails({
            projectId,
            card: "in_progress",
          })
        ).total,
      ).toBe(52);
    } finally {
      await db
        .prepare("DELETE FROM tasks WHERE project_id IN (?,?)")
        .bind(projectId, foreignProjectId)
        .run();
    }
  });
  it("bounds normal completed tasks independently of 2000+ history records and pages ties without duplicates", async () => {
    const projectId = await project();
    const completed = new Date(Date.now() - 86400000).toISOString();
    const prefix = op();
    await db.batch(
      Array.from({ length: 2007 }, (_, index) =>
        insertTask(
          db,
          `${prefix}-${String(index).padStart(4, "0")}`,
          completed,
          "done",
          projectId,
        ),
      ),
    );
    const activeId = `${prefix}-active`;
    await insertTask(db, activeId, null, "todo", projectId).run();
    const snapshot = await client().snapshot({ completedHistory: true });
    expect(snapshot.tasks.some((task) => task.id === activeId)).toBe(true);
    expect(
      snapshot.tasks.filter((task) => task.status === "done"),
    ).toHaveLength(50);
    expect(snapshot.completedTasksTruncated).toBe(true);
    expect(snapshot.taskSummaries?.projects[projectId].all).toMatchObject({
      all: 2008,
      completed: 2007,
      progress: 100,
    });
    const ids: string[] = [];
    let cursor: { completedAt: string; id: string } | undefined;
    do {
      const page = await client().tasks.history({ projectId, cursor });
      expect(page.tasks.length).toBeLessThanOrEqual(50);
      ids.push(...page.tasks.map((task) => task.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(ids).size).toBe(2007);
    expect(ids).toEqual([...ids].sort().reverse());
    expect(ids).not.toContain(activeId);
    expect(await client().tasks.summary({ projectId })).toMatchObject({
      all: 2008,
      completed: 2007,
    });
    const detailIds: string[] = [];
    let detailCursor: { updatedAt: string; id: string } | undefined;
    do {
      const page = await client().tasks.summaryDetails({
        projectId,
        card: "all",
        cursor: detailCursor,
      });
      expect(page.tasks.length).toBeLessThanOrEqual(50);
      expect(page.total).toBe(2008);
      expect(page.statusCounts).toEqual({
        todo: 1,
        in_progress: 0,
        done: 2007,
      });
      detailIds.push(...page.tasks.map((task) => task.id));
      detailCursor = page.nextCursor ?? undefined;
    } while (detailCursor);
    expect(new Set(detailIds).size).toBe(2008);
    expect(detailIds).toEqual([...ids, activeId]);
    const completedPage = await client().tasks.summaryDetails({
      projectId,
      card: "completed",
    });
    expect(completedPage.total).toBe(2007);
    expect(completedPage.tasks.map((task) => task.id)).toEqual(
      ids.slice(0, 50),
    );
    if (!completedPage.nextCursor)
      throw new Error("Expected a second summary page");
    const offsetPage = await client().tasks.summaryDetails({
      projectId,
      card: "completed",
      cursor: {
        ...completedPage.nextCursor,
        updatedAt: completedPage.nextCursor.updatedAt.replace("Z", "+00:00"),
      },
    });
    expect(offsetPage.tasks.map((task) => task.id)).toEqual(ids.slice(50, 100));
    const historyPage = await client().tasks.history({ projectId });
    if (!historyPage.nextCursor)
      throw new Error("Expected a second history page");
    const historyOffsetPage = await client().tasks.history({
      projectId,
      cursor: {
        ...historyPage.nextCursor,
        completedAt: new Date(
          new Date(historyPage.nextCursor.completedAt).getTime() +
            9 * 60 * 60 * 1000,
        )
          .toISOString()
          .replace("Z", "+09:00"),
      },
    });
    expect(historyOffsetPage.tasks.map((task) => task.id)).toEqual(
      ids.slice(50, 100),
    );
    await db
      .prepare("DELETE FROM tasks WHERE project_id=?")
      .bind(projectId)
      .run();
  }, 60000);

  it("restricts history and totals to participating projects, current assignee and literal search", async () => {
    const projectId = await project();
    const completed = new Date().toISOString();
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
      )
      .bind(projectId)
      .run();
    const target = `100% '_' ${op()}`;
    await db.batch([
      insertTask(db, target, completed, "done", projectId),
      insertTask(db, `${target}-decoy`, completed, "done", projectId),
    ]);
    await db
      .prepare(
        "UPDATE tasks SET title='100X decoy',assignee_id='demo-member' WHERE id=?",
      )
      .bind(`${target}-decoy`)
      .run();
    expect(
      (
        await client().tasks.history({ projectId, query: "100% '_'" })
      ).tasks.map((task) => task.id),
    ).toEqual([target]);
    expect(
      (await client().tasks.history({ projectId, mine: true })).tasks.map(
        (task) => task.id,
      ),
    ).toEqual([target]);
    expect(
      (
        await client("demo-member").tasks.history({ projectId, mine: true })
      ).tasks.map((task) => task.id),
    ).toEqual([`${target}-decoy`]);
    expect(
      await client("demo-member").tasks.summary({ projectId, mine: true }),
    ).toMatchObject({ all: 1, completed: 1 });
    expect(
      (
        await client().tasks.summaryDetails({
          projectId,
          mine: true,
          card: "completed",
        })
      ).tasks.map((task) => task.id),
    ).toEqual([target]);
    expect(
      (
        await client("demo-member").tasks.summaryDetails({
          projectId,
          mine: true,
          card: "all",
        })
      ).tasks.map((task) => task.id),
    ).toEqual([`${target}-decoy`]);
    const outsider = client("demo-outsider");
    for (const api of [outsider.tasks.history, outsider.tasks.summary])
      await expect(api({ projectId })).rejects.toMatchObject({ status: 403 });
    await expect(
      outsider.tasks.summaryDetails({ projectId, card: "all" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      (await outsider.tasks.summaryDetails({ card: "all" })).tasks.every(
        (task) => task.projectId === "project-private",
      ),
    ).toBe(true);
    await expect(
      client("logged-out").tasks.summaryDetails({ card: "all" }),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      (await outsider.tasks.history({})).tasks.every(
        (task) => task.projectId === "project-private",
      ),
    ).toBe(true);
    await expect(client("logged-out").tasks.history({})).rejects.toMatchObject({
      status: 401,
    });
    await expect(client("logged-out").tasks.summary({})).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      client().tasks.history({
        cursor: { completedAt: "invalid", id: target },
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client().tasks.history({ query: "a".repeat(101) }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client().tasks.summary({ at: "invalid" }),
    ).rejects.toMatchObject({ status: 400 });
    await db
      .prepare(
        "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
      )
      .bind(projectId)
      .run();
    await expect(
      client("demo-member").tasks.history({ projectId }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      client("demo-member").tasks.summaryDetails({
        projectId,
        card: "completed",
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      (
        await client("demo-member").tasks.summaryDetails({ card: "all" })
      ).tasks.some((task) => task.projectId === projectId),
    ).toBe(false);
    expect(
      (await client("demo-member").tasks.history({ query: "100% '_'" })).tasks,
    ).toHaveLength(0);
    await db
      .prepare("DELETE FROM tasks WHERE project_id=?")
      .bind(projectId)
      .run();
  });

  it("counts Japan deadlines and time offsets on the server even when completed tasks are personally hidden", async () => {
    const projectId = await project();
    const now = new Date("2026-10-10T05:00:00Z");
    const fields = {
      title: "",
      description: "",
      status: "todo" as const,
      priority: "none" as const,
      assigneeId: "demo-owner",
      dueDate: null,
      dueAt: null,
      attachmentIds: [],
    };
    for (const fixture of [
      { title: "今日", dueDate: "2026-10-10" },
      { title: "明日", dueDate: "2026-10-11" },
      { title: "3日後", dueDate: "2026-10-13" },
      { title: "4日後", dueDate: "2026-10-14" },
      { title: "昨日", dueDate: "2026-10-09" },
      { title: "今日の期限切れ", dueAt: "2026-10-10T13:59:59+09:00" },
      { title: "時刻境界", dueAt: now.toISOString() },
      { title: "UTCから明日", dueAt: "2026-10-10T15:00:00Z" },
      { title: "完了", status: "done" as const, dueDate: "2026-10-09" },
    ])
      await client().tasks.create({
        ...fields,
        ...fixture,
        projectId,
        operationId: op(),
      });
    const tasks = (await client().snapshot()).tasks.filter(
      (task) => task.projectId === projectId,
    );
    const summary = await client().tasks.summary({
      projectId,
      at: now.toISOString(),
    });
    expect(summary).toEqual(summarizeTasks(tasks, now));
    expect(summary).toMatchObject({
      all: 9,
      completed: 1,
      today: 3,
      upcoming: 3,
      overdue: 2,
    });
    expect(
      (
        await client().tasks.summary({
          projectId,
          at: new Date(now.getTime() + 1).toISOString(),
        })
      ).overdue,
    ).toBe(3);
    const expected = {
      today: ["今日", "今日の期限切れ", "時刻境界"],
      upcoming: ["明日", "3日後", "UTCから明日"],
      overdue: ["昨日", "今日の期限切れ"],
      completed: ["完了"],
      all: tasks.map((task) => task.title),
      progress: tasks.map((task) => task.title),
      todo: tasks
        .filter((task) => task.status === "todo")
        .map((task) => task.title),
      in_progress: tasks
        .filter((task) => task.status === "in_progress")
        .map((task) => task.title),
    };
    for (const card of [
      "all",
      "today",
      "upcoming",
      "overdue",
      "completed",
      "progress",
      "todo",
      "in_progress",
    ] as const) {
      const detail = await client().tasks.summaryDetails({
        projectId,
        card,
        at: now.toISOString(),
      });
      expect(detail.tasks.map((task) => task.title).sort()).toEqual(
        expected[card].sort(),
      );
      expect(detail.total).toBe(
        card === "progress" ? summary.all : summary[card],
      );
      expect(detail.nextCursor).toBeNull();
    }
    expect(
      (
        await client().tasks.summaryDetails({
          projectId,
          card: "overdue",
          at: new Date(now.getTime() + 1).toISOString(),
        })
      ).total,
    ).toBe(3);
    expect(
      (
        await client().tasks.summaryDetails({
          projectId,
          card: "today",
          at: "2026-10-10T15:00:00Z",
        })
      ).tasks
        .map((task) => task.title)
        .sort(),
    ).toEqual(["UTCから明日", "明日"].sort());
    await db
      .prepare("DELETE FROM tasks WHERE project_id=?")
      .bind(projectId)
      .run();
  });

  it("returns an empty breakdown and validates summary detail inputs", async () => {
    const projectId = await project();
    expect(
      await client().tasks.summaryDetails({ projectId, card: "progress" }),
    ).toEqual({
      total: 0,
      statusCounts: { todo: 0, in_progress: 0, done: 0 },
      tasks: [],
      nextCursor: null,
    });
    for (const input of [
      { card: "invalid" as "all" },
      { card: "all" as const, at: "invalid" },
      {
        card: "all" as const,
        cursor: { updatedAt: "invalid", id: "valid-id" },
      },
      {
        card: "all" as const,
        cursor: { updatedAt: new Date().toISOString(), id: "' OR 1=1 --" },
      },
      { card: "all" as const, projectId: "' OR 1=1 --" },
    ])
      await expect(client().tasks.summaryDetails(input)).rejects.toMatchObject({
        status: 400,
      });
  });

  it("keeps the completion anniversary on edits and starts a new year when a task is completed again", async () => {
    const fields = {
      title: "再完了",
      description: "",
      status: "done" as const,
      priority: "none" as const,
      assigneeId: null,
      dueDate: null,
      dueAt: null,
      attachmentIds: [],
    };
    const { id } = await client().tasks.create({
      ...fields,
      projectId: "project-web",
      operationId: op(),
    });
    const old = "2025-10-11T00:00:00.000Z";
    await db
      .prepare("UPDATE tasks SET completed_at=? WHERE id=?")
      .bind(old, id)
      .run();
    await client().tasks.update({
      ...fields,
      id,
      version: 1,
      title: "編集済み",
      operationId: op(),
    });
    const edited = (await client().tasks.get({ id })).task;
    expect(edited.completedAt).toBe(old);
    expect(completedTaskExpiresAt(edited)).toBe("2026-10-11T00:00:00.000Z");
    await client().tasks.update({
      ...fields,
      id,
      version: 2,
      status: "in_progress",
      operationId: op(),
    });
    expect((await client().tasks.get({ id })).task.completedAt).toBeNull();
    await client().tasks.update({
      ...fields,
      id,
      version: 3,
      operationId: op(),
    });
    const completed = (await client().tasks.get({ id })).task;
    expect(completed.completedAt).not.toBe(old);
    expect(
      Date.parse(completedTaskExpiresAt(completed) as string),
    ).toBeGreaterThan(Date.parse("2027-01-01T00:00:00.000Z"));
    await db.prepare("DELETE FROM tasks WHERE id=?").bind(id).run();
  });
});

it("runs one-year deletion through the deployed Worker daily Cron handler", async () => {
  const prefix = op();
  const expired = `${prefix}-expired`;
  const fresh = `${prefix}-fresh`;
  const unfinished = `${prefix}-unfinished`;
  await db.batch([
    insertTask(db, expired, "2020-01-01T00:00:00.000Z"),
    insertTask(db, fresh, new Date().toISOString()),
    insertTask(db, unfinished, "2020-01-01T00:00:00.000Z", "in_progress"),
  ]);
  try {
    await (await mf.getWorker()).scheduled({ cron: "0 18 * * *" });
    await expect(client().tasks.get({ id: expired })).rejects.toMatchObject({
      status: 404,
    });
    expect((await client().tasks.get({ id: fresh })).task.status).toBe("done");
    expect((await client().tasks.get({ id: unfinished })).task.status).toBe(
      "in_progress",
    );
    expect(
      (await client().tasks.history({ query: prefix })).tasks.map(
        (task) => task.id,
      ),
    ).toEqual([fresh]);
  } finally {
    await db
      .prepare("DELETE FROM tasks WHERE id IN (?,?,?)")
      .bind(expired, fresh, unfinished)
      .run();
  }
});

describe("automatic one-year deletion", () => {
  beforeEach(async () => {
    await cleanupDb.batch([
      cleanupDb.prepare("DELETE FROM notifications"),
      cleanupDb.prepare("DELETE FROM attachment_links"),
      cleanupDb.prepare("DELETE FROM attachments"),
      cleanupDb.prepare("DELETE FROM tasks"),
    ]);
  });
  const env = () => ({ DB: cleanupDb }) as Env;
  it("uses the exact anniversary, leap day and legacy timestamps and keeps incomplete/invalid records", async () => {
    const cases = [
      ["expired", "2024-02-28T00:00:00.000Z"],
      ["leap", "2024-02-29T00:00:00.000Z"],
      ["leap-jst", "2024-02-28T15:00:00.000Z"],
      ["later-ms", "2024-02-29T00:00:00.001Z"],
      ["jst-march", "2024-02-29T15:00:00.000Z"],
      ["future", "2024-03-01T00:00:00.000Z"],
      ["invalid", "invalid"],
    ];
    await cleanupDb.batch(
      cases.map(([id, date]) => insertTask(cleanupDb, id, date)),
    );
    await cleanupDb.batch([
      insertTask(cleanupDb, "legacy", null),
      insertTask(cleanupDb, "reopened", "2024-01-01T00:00:00.000Z", "todo"),
      insertTask(
        cleanupDb,
        "edited",
        "2024-01-01T00:00:00.000Z",
        "done",
        "project-web",
        "2025-02-28T00:00:00.000Z",
      ),
    ]);
    for (const [id, completedAt] of cases) {
      const sql = await cleanupDb
        .prepare(`SELECT ${taskExpirySql} AS expires FROM tasks WHERE id=?`)
        .bind(id)
        .first<{ expires: string | null }>();
      expect(sql?.expires).toBe(
        completedTaskExpiresAt({ completedAt, updatedAt: completedAt }),
      );
    }
    expect(
      await cleanupCompletedTasks(env(), new Date("2025-02-27T23:59:59.999Z")),
    ).toBe(3);
    expect(
      await cleanupCompletedTasks(env(), new Date("2025-02-28T00:00:00.000Z")),
    ).toBe(2);
    expect(
      (
        await cleanupDb
          .prepare("SELECT id FROM tasks ORDER BY id")
          .all<{ id: string }>()
      ).results.map((row) => row.id),
    ).toEqual(["future", "invalid", "jst-march", "later-ms", "reopened"]);
    expect(
      await cleanupCompletedTasks(env(), new Date("2025-02-28T00:00:00.001Z")),
    ).toBe(1);
  });

  it("removes task notifications and links atomically, cascades push deliveries and preserves source chat and shared files", async () => {
    await insertTask(
      cleanupDb,
      "expired-linked",
      "2024-01-01T00:00:00.000Z",
    ).run();
    await cleanupDb
      .prepare(
        "UPDATE tasks SET source_message_id='message-welcome' WHERE id='expired-linked'",
      )
      .run();
    await cleanupDb.batch([
      cleanupDb.prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) VALUES('expired-notification','demo-owner','project-web','assignment','expired-linked','private title','expired-linked-event','2024-01-01T00:00:00.000Z')",
      ),
      cleanupDb.prepare(
        "INSERT INTO push_devices(id,user_id,session_id,token,platform,registered_at) VALUES('device','demo-owner','session','test-device-token','ios','2024-01-01T00:00:00.000Z')",
      ),
      cleanupDb.prepare(
        "INSERT INTO push_deliveries(notification_id,device_id,next_attempt_at,updated_at) VALUES('expired-notification','device','2024-01-01T00:00:00.000Z','2024-01-01T00:00:00.000Z')",
      ),
      cleanupDb.prepare(
        "INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) VALUES('shared-file','project-web','demo-owner','test.pdf','application/pdf',1,'test-key','hash',1,'2024-01-01T00:00:00.000Z')",
      ),
      cleanupDb.prepare(
        "INSERT INTO attachment_links(attachment_id,target_type,target_id) VALUES('shared-file','task','expired-linked'),('shared-file','message','message-welcome')",
      ),
    ]);
    expect(
      await cleanupCompletedTasks(env(), new Date("2025-01-01T00:00:00.000Z")),
    ).toBe(1);
    for (const table of ["tasks", "notifications", "push_deliveries"])
      expect(
        await cleanupDb
          .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
          .first("n"),
      ).toBe(0);
    expect(
      await cleanupDb
        .prepare(
          "SELECT target_type FROM attachment_links WHERE attachment_id='shared-file'",
        )
        .first("target_type"),
    ).toBe("message");
    expect(
      await cleanupDb
        .prepare("SELECT id FROM messages WHERE id='message-welcome'")
        .first("id"),
    ).toBe("message-welcome");
    expect(
      await cleanupDb
        .prepare("SELECT COUNT(*) AS n FROM attachments")
        .first("n"),
    ).toBe(1);
    expect(
      (await cleanupDb.prepare("PRAGMA foreign_key_check").all()).results,
    ).toHaveLength(0);
    await cleanupDb.prepare("DELETE FROM push_devices WHERE id='device'").run();
  });

  it("rechecks a reopen or new completion before the transaction", async () => {
    await cleanupDb.batch([
      insertTask(cleanupDb, "reopened", "2024-01-01T00:00:00.000Z"),
      insertTask(cleanupDb, "recompleted", "2024-01-01T00:00:00.000Z"),
      insertTask(cleanupDb, "expired", "2024-01-01T00:00:00.000Z"),
    ]);
    const database = {
      prepare: cleanupDb.prepare.bind(cleanupDb),
      batch: async (statements: D1PreparedStatement[]) => {
        await cleanupDb.batch([
          cleanupDb.prepare(
            "UPDATE tasks SET status='todo',completed_at=NULL WHERE id='reopened'",
          ),
          cleanupDb.prepare(
            "UPDATE tasks SET completed_at='2025-01-01T00:00:00.000Z' WHERE id='recompleted'",
          ),
        ]);
        return cleanupDb.batch(statements);
      },
    } as unknown as D1Database;
    expect(
      await cleanupCompletedTasks(
        { DB: database } as Env,
        new Date("2025-01-01T00:00:00.000Z"),
      ),
    ).toBe(1);
    expect(
      (
        await cleanupDb
          .prepare("SELECT id FROM tasks ORDER BY id")
          .all<{ id: string }>()
      ).results.map((row) => row.id),
    ).toEqual(["recompleted", "reopened"]);
  });

  it("rolls back child deletion on failure, redacts errors and succeeds on retry", async () => {
    await insertTask(cleanupDb, "rollback", "2024-01-01T00:00:00.000Z").run();
    await cleanupDb
      .prepare(
        "INSERT INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) VALUES('rollback-notification','demo-owner','project-web','assignment','rollback','title','rollback-event','2024-01-01T00:00:00.000Z')",
      )
      .run();
    await cleanupDb
      .prepare(
        "CREATE TRIGGER fail_retention BEFORE DELETE ON tasks WHEN OLD.id='rollback' BEGIN SELECT RAISE(ABORT,'private database failure'); END",
      )
      .run();
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        cleanupCompletedTasks(env(), new Date("2025-01-01T00:00:00.000Z")),
      ).rejects.toThrow("TaskCleanupFailed");
      expect(
        await cleanupDb
          .prepare(
            "SELECT id FROM notifications WHERE id='rollback-notification'",
          )
          .first("id"),
      ).toBe("rollback-notification");
      expect(
        await cleanupDb
          .prepare("SELECT id FROM tasks WHERE id='rollback'")
          .first("id"),
      ).toBe("rollback");
      expect(JSON.stringify(logs.mock.calls)).not.toContain(
        "private database failure",
      );
    } finally {
      logs.mockRestore();
      await cleanupDb.prepare("DROP TRIGGER fail_retention").run();
    }
    expect(
      await cleanupCompletedTasks(env(), new Date("2025-01-01T00:00:00.000Z")),
    ).toBe(1);
  });

  it("deletes the oldest 2000 first and continues the backlog safely on the next run", async () => {
    await cleanupDb.batch(
      Array.from({ length: 2005 }, (_, i) => {
        const index = 2004 - i;
        return insertTask(
          cleanupDb,
          `old-${String(index).padStart(4, "0")}`,
          new Date(
            Date.parse("2020-01-01T00:00:00.000Z") + index * 60000,
          ).toISOString(),
        );
      }),
    );
    const now = new Date("2025-01-01T00:00:00.000Z");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await cleanupCompletedTasks(env(), now)).toBe(2000);
      expect(
        (
          await cleanupDb
            .prepare("SELECT id FROM tasks ORDER BY id")
            .all<{ id: string }>()
        ).results.map((row) => row.id),
      ).toEqual(["old-2000", "old-2001", "old-2002", "old-2003", "old-2004"]);
      expect(JSON.stringify(warn.mock.calls)).toContain(
        "completed_task_cleanup_backlog",
      );
      expect(await cleanupCompletedTasks(env(), now)).toBe(5);
      expect(await cleanupCompletedTasks(env(), now)).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it("continues the other daily steps and reports the failed deletion without private error details", async () => {
    let firstBatch = true;
    const database = {
      prepare: cleanupDb.prepare.bind(cleanupDb),
      batch: async (statements: D1PreparedStatement[]) => {
        if (firstBatch) {
          firstBatch = false;
          throw new Error("private service failure token");
        }
        return cleanupDb.batch(statements);
      },
    } as unknown as D1Database;
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await expect(
        dailyMaintenance({
          DB: database,
          FILES: await mf.getR2Bucket("FILES"),
        } as unknown as Env),
      ).rejects.toThrow("DailyMaintenanceFailed:completed_tasks");
      expect(JSON.stringify(logs.mock.calls)).toContain("TaskCleanupFailed");
      expect(JSON.stringify(logs.mock.calls)).not.toContain(
        "private service failure token",
      );
      expect(JSON.stringify(info.mock.calls)).toContain(
        "attachment_cleanup_completed",
      );
    } finally {
      logs.mockRestore();
      info.mockRestore();
    }
  });
});
