import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import type { Env } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  type RecurrenceRule,
  recurrenceDates,
  tokyoDate,
} from "../packages/shared/src/index";

let mf: Miniflare, db: D1Database, env: Env;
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
const rule: RecurrenceRule = { unit: "month", interval: 1, advanceDays: 1 };
const today = tokyoDate();
// The first day of next month: the second occurrence's addition date is then
// the last day of next month, always after the run day. With this month's
// first day it fell on the run day at month end and was added at registration.
const anchorFor = (day: string) => {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
};
const anchor = anchorFor(today);
const fields = {
  title: "月初の定期タスク",
  description: "共有する説明",
  projectId: "project-web",
  status: "todo" as const,
  priority: "high" as const,
  assigneeId: "demo-member",
  dueDate: anchor,
  dueAt: null,
  startDate: null,
  startAt: null,
  attachmentIds: [],
  recurrence: rule,
};
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Missing recurring test value");
  return value;
}
const atDay = (date: string) => new Date(`${date}T00:00:00+09:00`);
const dayFromToday = (days: number) =>
  new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);
async function create(extra: Partial<typeof fields> = {}) {
  const result = await owner.tasks.create({
    ...fields,
    ...extra,
    operationId: op(),
  });
  const task = (await owner.tasks.get({ id: result.id })).task;
  const series = (await owner.recurringTasks.list({})).tasks.find(
    (item) => item.id === task.recurringTaskId,
  );
  if (!series) throw new Error("Missing recurring test record");
  return { result, task, series };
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
      BETTER_AUTH_SECRET: "local-only-not-a-production-secret-taskroom-test",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  env = (await mf.getBindings()) as unknown as Env;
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
beforeEach(async () => {
  await db.batch([
    db.prepare("DROP TRIGGER IF EXISTS reject_recurring_notification"),
    db.prepare("DELETE FROM notifications WHERE event_key LIKE 'recurring:%'"),
    db.prepare("DELETE FROM tasks WHERE recurring_task_id IS NOT NULL"),
    db.prepare("DELETE FROM recurring_tasks"),
    db.prepare(
      "INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES('project-web','demo-owner','admin'),('project-web','demo-member','member')",
    ),
  ]);
});
afterAll(async () => {
  await mf?.dispose();
});

describe("recurring test schedule", () => {
  it("never makes the second occurrence due for addition on the day the tests run", () => {
    // Tests that call create() expect only the first task at registration.
    for (
      let time = Date.parse("2028-01-01T00:00:00Z");
      time <= Date.parse("2028-12-31T00:00:00Z");
      time += 86400000
    ) {
      const day = new Date(time).toISOString().slice(0, 10);
      const second = required(
        recurrenceDates({ dueDate: anchorFor(day) }, rule, 1),
      );
      expect(second.addDate > day, day).toBe(true);
    }
  });
});

describe("recurring task creation and access", () => {
  it("creates every already-due addition immediately and retries without duplicating them", async () => {
    const input = {
      ...fields,
      dueDate: dayFromToday(2),
      recurrence: { unit: "day" as const, interval: 2, advanceDays: 7 },
      operationId: op(),
    };
    const [first, retry] = await Promise.all([
      owner.tasks.create(input),
      owner.tasks.create(input),
    ]);
    expect(retry.id).toBe(first.id);
    const initial = (await owner.tasks.get({ id: first.id })).task;
    const tasks = await db
      .prepare(
        "SELECT id,due_date,status,recurring_occurrence FROM tasks WHERE recurring_task_id=? ORDER BY recurring_occurrence",
      )
      .bind(initial.recurringTaskId)
      .all();
    expect(tasks.results).toEqual([
      {
        id: first.id,
        due_date: dayFromToday(2),
        status: "todo",
        recurring_occurrence: 0,
      },
      {
        id: `repeat-${initial.recurringTaskId}-1`,
        due_date: dayFromToday(4),
        status: "todo",
        recurring_occurrence: 1,
      },
      {
        id: `repeat-${initial.recurringTaskId}-2`,
        due_date: dayFromToday(6),
        status: "todo",
        recurring_occurrence: 2,
      },
    ]);
    const series = (await owner.recurringTasks.list({})).tasks[0];
    expect(series).toMatchObject({
      nextOccurrence: 3,
      nextAddDate: dayFromToday(1),
      version: 1,
    });
    expect(await generateRecurringTasks(env, atDay(today))).toBe(0);
    expect(await generateRecurringTasks(env, atDay(dayFromToday(1)))).toBe(1);
    expect(
      (await owner.tasks.get({ id: `repeat-${series.id}-3` })).task.dueDate,
    ).toBe(dayFromToday(8));
    expect(await owner.tasks.create(input)).toEqual(first);
    expect((await owner.recurringTasks.list({})).tasks[0].nextOccurrence).toBe(
      4,
    );
  });
  it("creates the first task immediately and retries atomically without duplicates", async () => {
    const input = { ...fields, operationId: op() };
    const [first, retry] = await Promise.all([
      owner.tasks.create(input),
      owner.tasks.create(input),
    ]);
    expect(retry.id).toBe(first.id);
    const task = (await owner.tasks.get({ id: first.id })).task;
    expect(task).toMatchObject({
      title: fields.title,
      recurringOccurrence: 0,
      dueDate: anchor,
    });
    expect(task.recurringTaskId).toBeTruthy();
    const records = (await owner.recurringTasks.list({})).tasks;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      rule,
      active: true,
      canRun: true,
      nextOccurrence: 1,
      template: { title: fields.title, attachmentIds: [], status: "todo" },
    });
    expect(records[0].nextAddDate).toBe(
      recurrenceDates(fields, rule, 1)?.addDate,
    );
  });
  it.each([
    { unit: "week", advanceDays: 21, dueDate: dayFromToday(7), additional: 2 },
    { unit: "month", advanceDays: 70, dueDate: today, additional: 2 },
    {
      unit: "year",
      advanceDays: 365,
      dueDate: dayFromToday(-1),
      additional: 1,
    },
  ] as const)(
    "persists eligible $unit tasks and their notifications in the registration transaction",
    async ({ unit, advanceDays, dueDate, additional }) => {
      const recurrence = { unit, interval: 1, advanceDays };
      const { series } = await create({ dueDate, recurrence });
      const tasks = (
        await db
          .prepare(
            "SELECT due_date,recurring_occurrence FROM tasks WHERE recurring_task_id=? ORDER BY recurring_occurrence",
          )
          .bind(series.id)
          .all()
      ).results;
      expect(tasks).toEqual(
        Array.from({ length: additional + 1 }, (_, occurrence) => ({
          due_date: recurrenceDates({ dueDate }, recurrence, occurrence)
            ?.dueDate,
          recurring_occurrence: occurrence,
        })),
      );
      expect(series.nextOccurrence).toBe(additional + 1);
      expect(series.nextAddDate).toBe(
        recurrenceDates({ dueDate }, recurrence, additional + 1)?.addDate,
      );
      const notifications = (
        await db
          .prepare(
            "SELECT task_id,user_id,event_key FROM notifications WHERE event_key LIKE ? ORDER BY event_key",
          )
          .bind(`recurring:${series.id}:%`)
          .all()
      ).results;
      expect(notifications).toEqual(
        Array.from({ length: additional }, (_, index) => ({
          task_id: `repeat-${series.id}-${index + 1}`,
          user_id: "demo-member",
          event_key: `recurring:${series.id}:${index + 1}`,
        })),
      );
      expect(await generateRecurringTasks(env, atDay(today))).toBe(0);
    },
  );
  it("creates the maximum lead window without per-occurrence SQL statements and preserves timed task periods", async () => {
    const dueAt = `${dayFromToday(-1)}T15:30:00.000Z`;
    const startAt = new Date(Date.parse(dueAt) - 25 * 3600000).toISOString();
    const created = await owner.tasks.create({
      ...fields,
      dueDate: null,
      dueAt,
      startAt,
      status: "done",
      recurrence: { unit: "day", interval: 1, advanceDays: 365 },
      operationId: op(),
    });
    const initial = (await owner.tasks.get({ id: created.id })).task;
    const series = (await owner.recurringTasks.list({})).tasks[0];
    expect(initial.status).toBe("done");
    // The anchor is today in Japan, so tomorrow through 365 days ahead are added.
    const tasks = (
      await db
        .prepare(
          "SELECT status,completed_at,due_at,start_at,source_message_id,recurring_occurrence FROM tasks WHERE recurring_task_id=? ORDER BY recurring_occurrence",
        )
        .bind(series.id)
        .all<{
          status: string;
          completed_at: string | null;
          due_at: string;
          start_at: string;
          source_message_id: string | null;
          recurring_occurrence: number;
        }>()
    ).results;
    expect(tasks).toHaveLength(366);
    for (const task of tasks.slice(1)) {
      expect(task).toMatchObject({
        status: "todo",
        completed_at: null,
        source_message_id: null,
      });
      expect(Date.parse(task.due_at) - Date.parse(task.start_at)).toBe(
        25 * 3600000,
      );
    }
    expect(series).toMatchObject({
      nextOccurrence: 366,
      nextAddDate: dayFromToday(1),
    });
    expect(
      (
        await db
          .prepare(
            "SELECT COUNT(*) AS count FROM notifications WHERE event_key LIKE ?",
          )
          .bind(`recurring:${series.id}:%`)
          .first()
      )?.count,
    ).toBe(365);
    expect(await generateRecurringTasks(env, atDay(today))).toBe(0);
  });
  it("rolls back the initial task, additions, schedule and operation if one addition notification fails", async () => {
    const input = {
      ...fields,
      dueDate: dayFromToday(2),
      recurrence: { unit: "day" as const, interval: 2, advanceDays: 7 },
      operationId: op(),
    };
    await db
      .prepare(
        "CREATE TRIGGER reject_recurring_notification BEFORE INSERT ON notifications WHEN NEW.event_key LIKE 'recurring:%' BEGIN SELECT RAISE(ABORT,'recurring test failure'); END",
      )
      .run();
    await expect(owner.tasks.create(input)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
    expect((await owner.recurringTasks.list({})).tasks).toEqual([]);
    expect(
      (
        await db
          .prepare("SELECT id FROM tasks WHERE recurring_task_id IS NOT NULL")
          .all()
      ).results,
    ).toEqual([]);
    expect(
      await db
        .prepare("SELECT id FROM operations WHERE id=?")
        .bind(input.operationId)
        .first(),
    ).toBeNull();
    await db.prepare("DROP TRIGGER reject_recurring_notification").run();
    const created = await owner.tasks.create(input);
    const task = (await owner.tasks.get({ id: created.id })).task;
    expect(
      (
        await db
          .prepare("SELECT id FROM tasks WHERE recurring_task_id=?")
          .bind(task.recurringTaskId)
          .all()
      ).results,
    ).toHaveLength(3);
    expect(await owner.tasks.create(input)).toEqual(created);
  });
  it("requires a valid deadline and validates intervals on the server", async () => {
    for (const invalid of [
      { dueDate: null },
      { recurrence: { ...rule, interval: 0 } },
      { recurrence: { ...rule, interval: 1.5 } },
      { recurrence: { ...rule, advanceDays: -1 } },
      { recurrence: { ...rule, advanceDays: 366 } },
      { recurrence: { ...rule, unit: "year", interval: 2 } },
    ])
      await expect(
        owner.tasks.create({
          ...fields,
          ...invalid,
          operationId: op(),
        } as Parameters<AppRouterClient["tasks"]["create"]>[0]),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await owner.recurringTasks.list({})).tasks).toHaveLength(0);
  });
  it("protects shared templates with project membership and versions", async () => {
    const { series } = await create();
    expect(
      (
        await member.recurringTasks.list({ projectId: fields.projectId })
      ).tasks.map((item) => item.id),
    ).toContain(series.id);
    expect((await outsider.recurringTasks.list({})).tasks).toEqual([]);
    await expect(
      outsider.recurringTasks.list({ projectId: fields.projectId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      outsider.recurringTasks.setActive({
        id: series.id,
        version: 1,
        active: false,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      client("logged-out").recurringTasks.list({}),
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      owner.tasks.create({
        ...fields,
        projectId: "project-private",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const input = {
      id: series.id,
      version: 1,
      active: false,
      operationId: op(),
    };
    expect(await member.recurringTasks.setActive(input)).toEqual({
      version: 2,
    });
    expect(await member.recurringTasks.setActive(input)).toEqual({
      version: 2,
    });
    await expect(
      owner.recurringTasks.setActive({
        ...input,
        active: true,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("keeps the schedule after the first task is deleted and allows stopping future additions", async () => {
    const { series, task } = await create();
    await owner.tasks.delete({ id: task.id, version: 1, operationId: op() });
    expect((await owner.recurringTasks.list({})).tasks).toHaveLength(1);
    await owner.recurringTasks.setActive({
      id: series.id,
      version: 1,
      active: false,
      operationId: op(),
    });
    expect(
      await generateRecurringTasks(env, atDay(required(series.nextAddDate))),
    ).toBe(0);
  });
  it("caps templates atomically without preventing operation retries at the cap", async () => {
    const input = { ...fields, operationId: op() };
    const initial = await owner.tasks.create(input);
    const record = (await owner.recurringTasks.list({})).tasks[0];
    await db.batch(
      Array.from({ length: 98 }, (_, index) =>
        db
          .prepare(
            "INSERT INTO recurring_tasks(id,project_id,creator_id,template_json,unit,interval,advance_days,active,next_occurrence,next_add_date,version,created_at,updated_at) SELECT ?,project_id,creator_id,template_json,unit,interval,advance_days,0,next_occurrence,next_add_date,version,created_at,updated_at FROM recurring_tasks WHERE id=?",
          )
          .bind(`cap-${index}`, record.id),
      ),
    );
    const result = await Promise.allSettled([
      owner.tasks.create({ ...fields, operationId: op() }),
      member.tasks.create({ ...fields, operationId: op() }),
    ]);
    expect(result.filter((entry) => entry.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(result.filter((entry) => entry.status === "rejected")).toHaveLength(
      1,
    );
    expect(await owner.tasks.create(input)).toMatchObject({ id: initial.id });
    await expect(
      owner.tasks.create({ ...fields, operationId: op() }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const first = await owner.recurringTasks.list({});
    const second = await owner.recurringTasks.list({
      cursor: required(first.nextCursor),
    });
    expect(first.tasks).toHaveLength(50);
    expect(second.tasks).toHaveLength(50);
    expect(second.nextCursor).toBeNull();
    expect(
      new Set([...first.tasks, ...second.tasks].map((record) => record.id))
        .size,
    ).toBe(100);
  });
});

describe("editing a recurring task", () => {
  const edit = {
    title: "編集した定期タスク",
    description: "編集した説明",
    priority: "low" as const,
    assigneeId: "demo-owner",
    advanceDays: 3,
  };
  it("changes what later additions contain and when they are added", async () => {
    const { series } = await create();
    const input = { ...edit, id: series.id, version: 1, operationId: op() };
    expect(await member.recurringTasks.update(input)).toEqual({ version: 2 });
    // A retried request with a lost response returns the same result.
    expect(await member.recurringTasks.update(input)).toEqual({ version: 2 });
    const saved = required(
      (await owner.recurringTasks.list({})).tasks.find(
        (item) => item.id === series.id,
      ),
    );
    const next = required(recurrenceDates(saved.template, saved.rule, 1));
    expect(saved).toMatchObject({
      version: 2,
      rule: { ...rule, advanceDays: 3 },
      nextOccurrence: series.nextOccurrence,
      nextAddDate: next.addDate,
      template: {
        title: edit.title,
        description: edit.description,
        priority: edit.priority,
        assigneeId: edit.assigneeId,
        dueDate: fields.dueDate,
      },
    });
    expect(await generateRecurringTasks(env, atDay(next.addDate))).toBe(1);
    expect(
      (await owner.tasks.get({ id: `repeat-${series.id}-1` })).task,
    ).toMatchObject({
      title: edit.title,
      description: edit.description,
      priority: edit.priority,
      assigneeId: edit.assigneeId,
      dueDate: next.dueDate,
    });
  });
  it("keeps a stopped schedule stopped and its addition date for resume", async () => {
    const { series } = await create();
    await owner.recurringTasks.setActive({
      id: series.id,
      version: 1,
      active: false,
      operationId: op(),
    });
    await owner.recurringTasks.update({
      ...edit,
      id: series.id,
      version: 2,
      operationId: op(),
    });
    expect(
      (await owner.recurringTasks.list({})).tasks.find(
        (item) => item.id === series.id,
      ),
    ).toMatchObject({
      active: false,
      nextAddDate: series.nextAddDate,
      template: { title: edit.title },
    });
  });
  it("rejects outsiders, stale versions, invalid input and non-member assignees", async () => {
    const { series } = await create();
    await expect(
      outsider.recurringTasks.update({
        ...edit,
        id: series.id,
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      owner.recurringTasks.update({
        ...edit,
        assigneeId: "demo-outsider",
        id: series.id,
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      owner.recurringTasks.update({
        ...edit,
        title: "  ",
        id: series.id,
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      owner.recurringTasks.update({
        ...edit,
        advanceDays: 366,
        id: series.id,
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await owner.recurringTasks.update({
      ...edit,
      id: series.id,
      version: 1,
      operationId: op(),
    });
    await expect(
      member.recurringTasks.update({
        ...edit,
        title: "古い版からの変更",
        id: series.id,
        version: 1,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
describe("server-side recurring generation", () => {
  it("waits until the configured date in Japan, then generates once under concurrent retries", async () => {
    const { series } = await create();
    const when = atDay(required(series.nextAddDate));
    expect(
      await generateRecurringTasks(env, new Date(when.getTime() - 1)),
    ).toBe(0);
    const counts = await Promise.all([
      generateRecurringTasks(env, when),
      generateRecurringTasks(env, when),
    ]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await generateRecurringTasks(env, when)).toBe(0);
    const generated = await db
      .prepare(
        "SELECT id,status,due_date,assignee_id,priority,description,recurring_occurrence FROM tasks WHERE recurring_task_id=? ORDER BY recurring_occurrence",
      )
      .bind(series.id)
      .all();
    expect(generated.results).toHaveLength(2);
    expect(generated.results[1]).toMatchObject({
      id: `repeat-${series.id}-1`,
      status: "todo",
      due_date: recurrenceDates(fields, rule, 1)?.deadlineDay,
      assignee_id: "demo-member",
      priority: "high",
      description: fields.description,
      recurring_occurrence: 1,
    });
    const notifications = await db
      .prepare("SELECT user_id,event_key FROM notifications WHERE event_key=?")
      .bind(`recurring:${series.id}:1`)
      .all();
    expect(notifications.results).toEqual([
      { user_id: "demo-member", event_key: `recurring:${series.id}:1` },
    ]);
  });
  it("preserves the original template, timed deadline and period; future tasks start uncompleted", async () => {
    const dueDate = today;
    const dueAt = `${dueDate}T09:30:00.000Z`;
    const startAt = new Date(Date.parse(dueAt) - 25 * 3600000).toISOString();
    const input = {
      ...fields,
      dueDate: null,
      dueAt,
      startAt,
      status: "done" as const,
      recurrence: { unit: "week" as const, interval: 2, advanceDays: 3 },
      operationId: op(),
    };
    const created = await owner.tasks.create(input);
    const first = (await owner.tasks.get({ id: created.id })).task;
    await owner.tasks.update({
      ...fields,
      dueDate: null,
      dueAt,
      startAt,
      title: "この回だけの変更",
      id: first.id,
      version: 1,
      operationId: op(),
    });
    const series = (await owner.recurringTasks.list({})).tasks[0];
    await generateRecurringTasks(env, atDay(required(series.nextAddDate)));
    const next = (await owner.tasks.get({ id: `repeat-${series.id}-1` })).task;
    expect(next).toMatchObject({
      title: fields.title,
      status: "todo",
      completedAt: null,
      dueDate: null,
      startDate: null,
    });
    expect(next.dueAt).toBe(recurrenceDates(input, input.recurrence, 1)?.dueAt);
    expect(
      Date.parse(required(next.dueAt)) - Date.parse(required(next.startAt)),
    ).toBe(25 * 3600000);
  });
  it("does not assign or notify a member who left the project", async () => {
    const { series } = await create();
    await db
      .prepare(
        "DELETE FROM project_members WHERE project_id=? AND user_id='demo-member'",
      )
      .bind(fields.projectId)
      .run();
    expect(
      await generateRecurringTasks(env, atDay(required(series.nextAddDate))),
    ).toBe(1);
    expect(
      (await owner.tasks.get({ id: `repeat-${series.id}-1` })).task.assigneeId,
    ).toBeNull();
    expect(
      (
        await db
          .prepare("SELECT id FROM notifications WHERE event_key=?")
          .bind(`recurring:${series.id}:1`)
          .all()
      ).results,
    ).toEqual([]);
  });
  it.each(["leave", "remove"] as const)(
    "clears recurring assignees on %s without restoring them after rejoining",
    async (action) => {
      const { series } = await create();
      const { series: unrelated } = await create({ assigneeId: "demo-owner" });
      const { series: otherProject } = await create({
        projectId: "project-brand",
      });
      const created = await member.tasks.create({
        ...fields,
        operationId: op(),
      });
      const ownedTask = (await owner.tasks.get({ id: created.id })).task;
      const owned = required(
        (await owner.recurringTasks.list({})).tasks.find(
          (item) => item.id === ownedTask.recurringTaskId,
        ),
      );
      const operationId = op();
      const depart = () =>
        action === "leave"
          ? member.projects.leave({ projectId: fields.projectId, operationId })
          : owner.projects.removeMember({
              projectId: fields.projectId,
              userId: "demo-member",
              operationId,
            });
      await depart();
      await depart();
      const schedules = (await owner.recurringTasks.list({})).tasks;
      expect(schedules.find((item) => item.id === series.id)).toMatchObject({
        template: { assigneeId: null },
        active: true,
        version: series.version + 1,
      });
      expect(schedules.find((item) => item.id === owned.id)).toMatchObject({
        template: { assigneeId: null },
        active: false,
        version: owned.version + 1,
      });
      for (const original of [unrelated, otherProject])
        expect(schedules.find((item) => item.id === original.id)).toEqual(
          original,
        );
      // Project departure must preserve the confirmed workspace creation policy.
      expect(
        await db
          .prepare(
            "SELECT 1 FROM workspace_members WHERE workspace_id='workspace-main' AND user_id='demo-member'",
          )
          .first(),
      ).not.toBeNull();
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) VALUES(?,'demo-member','member')",
        )
        .bind(fields.projectId)
        .run();
      await generateRecurringTasks(env, atDay(required(series.nextAddDate)));
      expect(
        (await owner.tasks.get({ id: `repeat-${series.id}-1` })).task
          .assigneeId,
      ).toBeNull();
      expect(
        await db
          .prepare("SELECT 1 FROM notifications WHERE event_key=?")
          .bind(`recurring:${series.id}:1`)
          .first(),
      ).toBeNull();
    },
  );
  it("stops when the creator leaves; a remaining member can take over on resume", async () => {
    const { series } = await create();
    await db
      .prepare(
        "DELETE FROM project_members WHERE project_id=? AND user_id='demo-owner'",
      )
      .bind(fields.projectId)
      .run();
    expect(
      await generateRecurringTasks(env, atDay(required(series.nextAddDate))),
    ).toBe(0);
    expect((await member.recurringTasks.list({})).tasks[0]).toMatchObject({
      active: true,
      canRun: false,
    });
    await expect(
      owner.recurringTasks.setActive({
        id: series.id,
        version: 1,
        active: false,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await member.recurringTasks.setActive({
      id: series.id,
      version: 1,
      active: true,
      operationId: op(),
    });
    expect((await member.recurringTasks.list({})).tasks[0]).toMatchObject({
      creatorId: "demo-member",
      active: true,
      canRun: true,
    });
    expect(
      await generateRecurringTasks(env, atDay(required(series.nextAddDate))),
    ).toBe(1);
  });
  it("rolls back both the task and cursor after a partial failure and succeeds on retry", async () => {
    const { series } = await create();
    await db
      .prepare(
        "CREATE TRIGGER reject_recurring_notification BEFORE INSERT ON notifications WHEN NEW.event_key LIKE 'recurring:%' BEGIN SELECT RAISE(ABORT,'recurring test failure'); END",
      )
      .run();
    await expect(
      generateRecurringTasks(env, atDay(required(series.nextAddDate))),
    ).rejects.toThrow("RecurringTaskGenerationFailed");
    expect(
      (
        await db
          .prepare("SELECT id FROM tasks WHERE recurring_task_id=?")
          .bind(series.id)
          .all()
      ).results,
    ).toHaveLength(1);
    expect((await owner.recurringTasks.list({})).tasks[0]).toMatchObject({
      version: 1,
      nextOccurrence: 1,
    });
    await db.prepare("DROP TRIGGER reject_recurring_notification").run();
    expect(
      await generateRecurringTasks(env, atDay(required(series.nextAddDate))),
    ).toBe(1);
  });
  it("keeps the cursor when a generated task is later deleted", async () => {
    const { series } = await create();
    const when = atDay(required(series.nextAddDate));
    await generateRecurringTasks(env, when);
    await owner.tasks.delete({
      id: `repeat-${series.id}-1`,
      version: 1,
      operationId: op(),
    });
    expect(await generateRecurringTasks(env, when)).toBe(0);
    expect((await owner.recurringTasks.list({})).tasks[0].nextOccurrence).toBe(
      2,
    );
  });
  it("recovers missed additions with bounded work, and resume skips expired cycles", async () => {
    const { series } = await create();
    const fourth = required(recurrenceDates(fields, rule, 4));
    for (let index = 0; index < 4; index++)
      expect(await generateRecurringTasks(env, atDay(fourth.addDate))).toBe(1);
    expect(await generateRecurringTasks(env, atDay(fourth.addDate))).toBe(0);
    // Resume must never rewind even if the device date precedes this test's simulated server runs.
    const advanced = (await owner.recurringTasks.list({})).tasks[0];
    await owner.recurringTasks.setActive({
      id: series.id,
      version: advanced.version,
      active: false,
      operationId: op(),
    });
    await owner.recurringTasks.setActive({
      id: series.id,
      version: advanced.version + 1,
      active: true,
      operationId: op(),
    });
    expect((await owner.recurringTasks.list({})).tasks[0].nextOccurrence).toBe(
      5,
    );
  });
  it("preserves queued occurrences when an already active schedule is enabled again", async () => {
    const { series } = await create();
    // Simulate an older schedule whose Cron cursor has not advanced yet.
    const template = { ...series.template, dueDate: dayFromToday(-90) };
    const queued = required(
      recurrenceDates(template, rule, series.nextOccurrence),
    );
    expect(queued.addDate < today).toBe(true);
    await db
      .prepare(
        "UPDATE recurring_tasks SET template_json=?,next_add_date=? WHERE id=?",
      )
      .bind(JSON.stringify(template), queued.addDate, series.id)
      .run();
    const input = {
      id: series.id,
      version: series.version,
      active: true,
      operationId: op(),
    };
    expect(await owner.recurringTasks.setActive(input)).toEqual({
      version: series.version + 1,
    });
    expect(await owner.recurringTasks.setActive(input)).toEqual({
      version: series.version + 1,
    });
    expect((await owner.recurringTasks.list({})).tasks[0]).toMatchObject({
      active: true,
      nextOccurrence: series.nextOccurrence,
      nextAddDate: queued.addDate,
    });
  });
});
