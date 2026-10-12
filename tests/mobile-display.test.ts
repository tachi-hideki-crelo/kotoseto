import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  parseTaskCache,
  serializeTaskCache,
} from "../apps/native/src/lib/cache-data";
import { monthGrid, monthWeeks } from "../apps/native/src/lib/calendar";
import {
  moveSummaryCard,
  summarySettingsOrder,
  toggleSummaryCard,
} from "../apps/native/src/lib/display-settings";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  isTaskVisible,
  type Layout,
  layoutSchema,
  type Snapshot,
  type Task,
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

describe("independent mobile and Web display preferences", () => {
  it("defaults old clients to Web and saves separate versions, views, cards, theme and completed visibility", async () => {
    const before = await owner.snapshot();
    const web: Layout = {
      ...before.layout,
      theme: "dark",
      summaryCards: ["today", "all"],
      views: [before.layout.views[0]],
    };
    await owner.layout.save({
      workspaceId: "workspace-main",
      layout: web,
      version: before.layoutVersion,
      operationId: op(),
    });
    const mobileBefore = await owner.snapshot({
      platform: "mobile",
      summaryCardsVersion: 2,
    });
    expect(mobileBefore.layout).toEqual(DEFAULT_LAYOUT);
    expect(mobileBefore.layoutVersion).toBe(0);
    const mobile: Layout = {
      ...mobileBefore.layout,
      theme: "light",
      completedTaskVisibility: "immediate",
      summaryCards: ["overdue", "upcoming"],
      views: [...mobileBefore.layout.views].reverse(),
    };
    await owner.layout.save({
      workspaceId: "workspace-main",
      platform: "mobile",
      layout: mobile,
      version: 0,
      operationId: op(),
    });
    const [webAfter, mobileAfter] = await Promise.all([
      owner.snapshot(),
      owner.snapshot({ platform: "mobile" }),
    ]);
    expect(webAfter.layout).toEqual(web);
    expect(webAfter.layoutVersion).toBe(1);
    expect(mobileAfter.layout).toEqual(mobile);
    expect(mobileAfter.layoutVersion).toBe(1);
    expect(mobileAfter.tasks).toEqual(webAfter.tasks);
    expect(mobileAfter.messages).toEqual(webAfter.messages);
    expect(mobileAfter.people).toEqual(webAfter.people);
  });
  it("allows simultaneous writes to the two platforms without cross-platform conflicts", async () => {
    const [web, mobile] = await Promise.all([
      owner.snapshot(),
      owner.snapshot({ platform: "mobile" }),
    ]);
    const result = await Promise.all([
      owner.layout.save({
        workspaceId: "workspace-main",
        layout: { ...web.layout, summaryCards: [] },
        version: web.layoutVersion,
        operationId: op(),
      }),
      owner.layout.save({
        workspaceId: "workspace-main",
        platform: "mobile",
        layout: { ...mobile.layout, summaryCards: ["completed"] },
        version: mobile.layoutVersion,
        operationId: op(),
      }),
    ]);
    expect(result.map((item) => item.version)).toEqual([2, 2]);
    expect((await owner.snapshot()).layout.summaryCards).toEqual([]);
    expect(
      (await owner.snapshot({ platform: "mobile" })).layout.summaryCards,
    ).toEqual(["completed"]);
  });
  it("preserves mobile preferences for omitted legacy fields and rejects stale/rebound operations without changing Web", async () => {
    const web = await owner.snapshot(),
      mobile = await owner.snapshot({ platform: "mobile" });
    const {
      summaryCards: _cards,
      completedTaskVisibility: _visibility,
      ...legacy
    } = mobile.layout;
    const input = {
      workspaceId: "workspace-main",
      platform: "mobile" as const,
      layout: legacy,
      version: mobile.layoutVersion,
      operationId: op(),
    };
    const result = await owner.layout.save(input);
    expect(await owner.layout.save(input)).toEqual(result);
    await expect(
      owner.layout.save({ ...input, platform: "web" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      owner.layout.save({ ...input, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const after = await owner.snapshot({ platform: "mobile" });
    expect(after.layout.summaryCards).toEqual(mobile.layout.summaryCards);
    expect(after.layout.completedTaskVisibility).toBe(
      mobile.layout.completedTaskVisibility,
    );
    expect((await owner.snapshot()).layout).toEqual(web.layout);
    expect((await owner.snapshot()).layoutVersion).toBe(web.layoutVersion);
  });
  it("isolates users and workspace authorization, including malformed platform input", async () => {
    expect(
      (await member.snapshot({ platform: "mobile", summaryCardsVersion: 2 }))
        .layout,
    ).toEqual(DEFAULT_LAYOUT);
    await member.layout.save({
      workspaceId: "workspace-main",
      platform: "mobile",
      layout: { ...DEFAULT_LAYOUT, theme: "dark" },
      version: 0,
      operationId: op(),
    });
    expect((await owner.snapshot({ platform: "mobile" })).layout.theme).toBe(
      "light",
    );
    await expect(
      outsider.layout.save({
        workspaceId: "workspace-main",
        platform: "mobile",
        layout: DEFAULT_LAYOUT,
        version: 0,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      await db
        .prepare(
          "SELECT COUNT(*) AS n FROM mobile_page_layouts WHERE user_id='demo-outsider' AND workspace_id='workspace-main'",
        )
        .first("n"),
    ).toBe(0);
    await expect(
      client("logged-out").snapshot({ platform: "mobile" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      owner.snapshot({ platform: "android" as "mobile" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("keeps memo and project changes shared regardless of display platform", async () => {
    const note = await owner.notes.create({
      title: "共有設定に依存しない個人メモ",
      body: "本文",
      operationId: op(),
    });
    await owner.snapshot({ platform: "mobile" });
    expect((await owner.notes.get({ id: note.id })).body).toBe("本文");
    expect((await member.notes.list({ query: note.title })).notes).toEqual([]);
    const project = await owner.projects.create({
      workspaceId: "workspace-main",
      name: "スマホから作成",
      description: "",
      color: "#62866b",
      emoji: "📁",
      operationId: op(),
    });
    await owner.projects.update({
      id: project.id,
      name: "変更したプロジェクト",
      description: "更新",
      color: "#d47762",
      emoji: "🎯",
      operationId: op(),
    });
    for (const platform of ["web", "mobile"] as const)
      expect(
        (await owner.snapshot({ platform })).projects.find(
          (item) => item.id === project.id,
        ),
      ).toMatchObject({
        name: "変更したプロジェクト",
        color: "#d47762",
        emoji: "🎯",
        role: "admin",
      });
    await expect(
      member.projects.update({
        id: project.id,
        name: "無権限変更",
        description: "",
        color: "#62866b",
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("seeds existing preferences once without overwriting either platform's later changes", async () => {
    const before = await owner.snapshot({ platform: "mobile" });
    const layout = {
      ...DEFAULT_LAYOUT,
      theme: "dark",
      summaryCards: ["overdue", "today"],
    };
    await db.batch([
      db.prepare(
        "INSERT INTO workspaces(id,name,owner_id) VALUES('workspace-z-legacy','既存スペース','demo-owner')",
      ),
      db
        .prepare(
          "INSERT INTO page_layouts(user_id,workspace_id,data,version) VALUES('demo-owner','workspace-z-legacy',?,7)",
        )
        .bind(JSON.stringify(layout)),
    ]);
    const migration = await readFile(
      "packages/db/migrations/0010_mobile_page_layouts.sql",
      "utf8",
    );
    await db.prepare(migration.split("--> statement-breakpoint")[1]).run();
    const copied = await db
      .prepare(
        "SELECT data,version FROM mobile_page_layouts WHERE user_id='demo-owner' AND workspace_id='workspace-z-legacy'",
      )
      .first<{ data: string; version: number }>();
    expect(JSON.parse(copied?.data ?? "null")).toEqual(layout);
    expect(copied?.version).toBe(7);
    expect((await owner.snapshot({ platform: "mobile" })).layout).toEqual(
      before.layout,
    );
    expect((await owner.snapshot({ platform: "mobile" })).layoutVersion).toBe(
      before.layoutVersion,
    );
  });
});

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    projectId: "project-web",
    title: id,
    description: "",
    status: "todo",
    priority: "none",
    assigneeId: null,
    startDate: null,
    startAt: null,
    dueDate: null,
    dueAt: null,
    sourceMessageId: null,
    version: 1,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    completedAt: null,
    ...fields,
  };
}
describe("mobile calendar period bars", () => {
  it("shows every day of an inclusive period, and clips separate bars across week and month boundaries", () => {
    const period = task("period", {
      startDate: "2026-09-30",
      dueDate: "2026-10-13",
    });
    const days = monthGrid([period], "2026-10");
    expect(
      days.filter((day) => day.tasks.length).map((day) => day.date),
    ).toHaveLength(14);
    expect(days.find((day) => day.date === "2026-09-30")?.tasks).toEqual([
      period,
    ]);
    expect(days.find((day) => day.date === "2026-10-13")?.tasks).toEqual([
      period,
    ]);
    expect(days.find((day) => day.date === "2026-10-14")?.tasks).toEqual([]);
    const bars = monthWeeks([period], "2026-10").flatMap((week) => week.bars);
    expect(
      bars.map((bar) => [
        bar.offset,
        bar.length,
        bar.continuesBefore,
        bar.continuesAfter,
      ]),
    ).toEqual([
      [2, 5, false, true],
      [0, 7, true, true],
      [0, 2, true, false],
    ]);
  });
  it("uses Tokyo dates for mixed and timed ranges, start-only and single-day tasks", () => {
    const timed = task("timed", {
      startAt: "2026-10-10T15:00:00Z",
      dueAt: "2026-10-12T14:59:00Z",
    });
    const startOnly = task("start", { startDate: "2026-10-10" }),
      dueOnly = task("due", { dueDate: "2026-10-10" });
    const days = monthGrid(
      [timed, startOnly, dueOnly, task("undated")],
      "2026-10",
    );
    expect(
      days
        .find((day) => day.date === "2026-10-10")
        ?.tasks.map((item) => item.id),
    ).toEqual(["start", "due"]);
    expect(days.find((day) => day.date === "2026-10-11")?.tasks).toEqual([
      timed,
    ]);
    expect(days.find((day) => day.date === "2026-10-12")?.tasks).toEqual([
      timed,
    ]);
    expect(days.find((day) => day.date === "2026-10-13")?.tasks).toEqual([]);
    expect(
      monthWeeks(
        [task("leap", { startDate: "2028-02-28", dueDate: "2028-03-02" })],
        "2028-02",
      ).at(-1)?.bars[0].length,
    ).toBe(4);
  });
  it("assigns non-overlapping lanes and reuses them for adjacent tasks", () => {
    const tasks = [
      task("long", { startDate: "2026-10-05", dueDate: "2026-10-08" }),
      task("overlap", { startDate: "2026-10-06", dueDate: "2026-10-07" }),
      task("adjacent", { startDate: "2026-10-09", dueDate: "2026-10-10" }),
    ];
    const week = monthWeeks(tasks, "2026-10").find(
      (week) => week.days[0].date === "2026-10-05",
    );
    expect(week?.bars.map((bar) => [bar.task.id, bar.lane])).toEqual([
      ["long", 0],
      ["overlap", 1],
      ["adjacent", 0],
    ]);
    expect(week?.lanes).toBe(2);
    expect(monthGrid([], "2026-13")).toEqual([]);
  });
});
describe("mobile summary settings and cache boundary", () => {
  it("normalizes a cached mobile progress card when upgrading without importing PC preferences", () => {
    const snapshot = {
      user: { id: "u" },
      projects: [],
      tasks: [],
      layout: {
        ...DEFAULT_LAYOUT,
        summaryCards: ["today", "progress", "overdue"],
      },
    } as unknown as Snapshot;
    const raw = serializeTaskCache(snapshot, 1000);
    expect(parseTaskCache(raw, "u", 2000)?.layout.summaryCards).toEqual([
      "today",
      "todo",
      "in_progress",
      "overdue",
    ]);
  });
  it("preserves selected card order when moving, hiding, re-enabling and hiding all cards", () => {
    let cards = DEFAULT_LAYOUT.summaryCards;
    cards = moveSummaryCard(cards, "completed", -1);
    expect(cards).toEqual(["all", "completed", "today", "todo", "in_progress"]);
    expect(moveSummaryCard(cards, "all", -1)).toBe(cards);
    cards = toggleSummaryCard(cards, "completed");
    cards = toggleSummaryCard(cards, "overdue");
    expect(cards).toEqual(["all", "today", "todo", "in_progress", "overdue"]);
    expect(summarySettingsOrder(cards)).toEqual([
      "all",
      "today",
      "todo",
      "in_progress",
      "overdue",
      "upcoming",
      "completed",
    ]);
    expect(
      layoutSchema.safeParse({ ...DEFAULT_LAYOUT, summaryCards: [] }).success,
    ).toBe(true);
    expect(
      layoutSchema.safeParse({
        ...DEFAULT_LAYOUT,
        summaryCards: ["all", "all"],
      }).success,
    ).toBe(false);
  });
  it("does not reuse a previous Web-layout cache after upgrading the app", () => {
    const snapshot = {
      user: { id: "u" },
      projects: [],
      tasks: [],
      layout: DEFAULT_LAYOUT,
    } as unknown as Snapshot;
    const raw = serializeTaskCache(snapshot, 1000),
      legacy = JSON.parse(raw);
    delete legacy.layoutPlatform;
    expect(parseTaskCache(raw, "u", 2000)?.layout).toEqual(DEFAULT_LAYOUT);
    expect(parseTaskCache(JSON.stringify(legacy), "u", 2000)).toBeNull();
  });
  it("applies completed visibility to normal mobile views while leaving shared tasks intact", () => {
    const completed = task("done", {
      status: "done",
      completedAt: "2026-10-01T00:00:00Z",
    });
    expect(isTaskVisible(completed, "immediate")).toBe(false);
    expect(
      isTaskVisible(completed, "7_days", new Date("2026-10-07T23:59:59Z")),
    ).toBe(true);
    expect(
      isTaskVisible(completed, "7_days", new Date("2026-10-08T00:00:00Z")),
    ).toBe(false);
    expect(isTaskVisible(completed, "keep")).toBe(true);
    expect(isTaskVisible(task("active"), "immediate")).toBe(true);
    expect(completed.status).toBe("done");
  });
});
