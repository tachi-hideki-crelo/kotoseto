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
const anchor = `${today.slice(0, 7)}-01`;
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

describe("recurring task creation and access", () => {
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
});
