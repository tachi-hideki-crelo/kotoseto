import { describe, expect, it } from "vitest";
import {
  type CompletedTaskVisibility,
  completedTaskExpiresAt,
  DEFAULT_LAYOUT,
  DEFAULT_SUMMARY_CARDS,
  filterTasks,
  formatStorageBytes,
  hasDescription,
  isTaskVisible,
  layoutSaveSchema,
  layoutSchema,
  legacySummaryCards,
  matchesFileSignature,
  mergeLegacySummaryCards,
  normalizeSummaryCards,
  reminderTime,
  safeFileName,
  summarizeTasks,
  type Task,
  taskFieldsSchema,
  tokyoDate,
  viewSchema,
} from "../packages/shared/src/index";

const task = (
  id: string,
  dueDate: string | null,
  status: Task["status"] = "todo",
): Task => ({
  id,
  projectId: "p",
  title: id,
  description: "",
  status,
  priority: "none",
  assigneeId: "u",
  dueDate,
  dueAt: null,
  version: 1,
  sourceMessageId: null,
  createdAt: "2026-09-24T00:00:00.000Z",
  updatedAt: "2026-09-24T00:00:00.000Z",
  completedAt: status === "done" ? "2026-09-24T00:00:00.000Z" : null,
});
describe("one-year completed task retention", () => {
  it.each([
    ["2026-10-10T04:12:13.456Z", "2027-10-10T04:12:13.456Z"],
    ["2024-02-29T00:12:13.456Z", "2025-02-28T00:12:13.456Z"],
    ["2024-02-28T15:12:13.456Z", "2025-02-27T15:12:13.456Z"],
    ["2024-02-29T15:12:13.456Z", "2025-02-28T15:12:13.456Z"],
    ["2023-02-28T15:12:13.456Z", "2024-02-29T15:12:13.456Z"],
  ])("uses the Japan calendar anniversary of %s", (completedAt, expected) => {
    expect(
      completedTaskExpiresAt({
        completedAt,
        updatedAt: "2026-10-10T00:00:00.000Z",
      }),
    ).toBe(expected);
  });
  it("falls back to the legacy update timestamp and preserves unparseable records", () => {
    expect(
      completedTaskExpiresAt({
        completedAt: null,
        updatedAt: "2026-10-10T00:00:00.000Z",
      }),
    ).toBe("2027-10-10T00:00:00.000Z");
    expect(
      completedTaskExpiresAt({
        completedAt: "invalid",
        updatedAt: "2026-10-10T00:00:00.000Z",
      }),
    ).toBeNull();
  });
});
describe("personal completed task visibility", () => {
  it("defaults old layouts to keeping tasks and accepts only the five policies", () => {
    const legacy = { views: DEFAULT_LAYOUT.views, theme: "light" };
    expect(layoutSchema.parse(legacy).completedTaskVisibility).toBe("keep");
    expect(
      layoutSaveSchema.parse(legacy).completedTaskVisibility,
    ).toBeUndefined();
    for (const value of ["keep", "immediate", "7_days", "1_month", "3_months"])
      expect(
        layoutSaveSchema.safeParse({
          ...DEFAULT_LAYOUT,
          completedTaskVisibility: value,
        }).success,
      ).toBe(true);
    for (const value of ["delete", "30_days", null, 7, {}])
      expect(
        layoutSaveSchema.safeParse({
          ...DEFAULT_LAYOUT,
          completedTaskVisibility: value,
        }).success,
      ).toBe(false);
  });
  it("keeps unfinished tasks visible and allows hidden tasks to be shown again", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const done = task("done", null, "done");
    expect(isTaskVisible(done, undefined, now)).toBe(true);
    for (const policy of [
      "immediate",
      "7_days",
      "1_month",
      "3_months",
    ] as const) {
      expect(isTaskVisible(done, policy, now)).toBe(false);
      for (const status of ["todo", "in_progress"] as const)
        expect(isTaskVisible({ ...done, status }, policy, now)).toBe(true);
    }
    expect(isTaskVisible(done, "keep", now)).toBe(true);
    expect(done.status).toBe("done");
  });
  it("hides at exactly seven elapsed days, independent of the deadline and later edits", () => {
    const done = {
      ...task("done", "2026-10-01", "done"),
      completedAt: "2026-10-10T23:30:00+09:00",
      updatedAt: "2026-10-17T14:29:59.999Z",
    };
    expect(
      isTaskVisible(done, "7_days", new Date("2026-10-17T14:29:59.999Z")),
    ).toBe(true);
    expect(
      isTaskVisible(done, "7_days", new Date("2026-10-17T14:30:00Z")),
    ).toBe(false);
    expect(
      isTaskVisible(done, "7_days", new Date("2026-10-18T00:00:00Z")),
    ).toBe(false);
  });
  it.each([
    ["1_month", "2026-01-31T23:45:12.345+09:00", "2026-02-28T14:45:12.345Z"],
    ["1_month", "2028-01-31T00:15:00+09:00", "2028-02-28T15:15:00Z"],
    ["1_month", "2026-08-31T10:00:00+09:00", "2026-09-30T01:00:00Z"],
    ["1_month", "2026-12-31T23:00:00+09:00", "2027-01-31T14:00:00Z"],
    ["3_months", "2026-11-30T00:15:00+09:00", "2027-02-27T15:15:00Z"],
    ["3_months", "2027-11-30T09:00:00+09:00", "2028-02-29T00:00:00Z"],
    ["3_months", "2026-01-31T09:00:00+09:00", "2026-04-30T00:00:00Z"],
    ["3_months", "2026-10-10T14:00:00+09:00", "2027-01-10T05:00:00Z"],
  ])(
    "%s uses Japan calendar months from %s, including month-end clamping",
    (policy, completedAt, hideAt) => {
      const done = { ...task("done", null, "done"), completedAt };
      const boundary = new Date(hideAt);
      expect(
        isTaskVisible(
          done,
          policy as CompletedTaskVisibility,
          new Date(boundary.getTime() - 1),
        ),
      ).toBe(true);
      expect(
        isTaskVisible(done, policy as CompletedTaskVisibility, boundary),
      ).toBe(false);
    },
  );
  it("uses legacy timestamps conservatively and never hides an unknown age", () => {
    const legacy = { ...task("legacy", null, "done"), completedAt: null };
    expect(
      isTaskVisible(legacy, "7_days", new Date("2026-09-30T23:59:59.999Z")),
    ).toBe(true);
    expect(
      isTaskVisible(legacy, "7_days", new Date("2026-10-01T00:00:00Z")),
    ).toBe(false);
    const invalid = { ...legacy, updatedAt: "invalid" };
    expect(isTaskVisible(invalid, "7_days")).toBe(true);
    expect(isTaskVisible(invalid, "immediate")).toBe(false);
    expect(isTaskVisible(legacy, "1_month", new Date("invalid"))).toBe(true);
    expect(
      isTaskVisible(legacy, "7_days", new Date("2026-09-20T00:00:00Z")),
    ).toBe(true);
  });
  it("starts the period again after a task is reopened and completed again", () => {
    const now = new Date("2026-10-10T00:00:00Z");
    const old = task("done", null, "done");
    expect(isTaskVisible(old, "7_days", now)).toBe(false);
    const reopened = { ...old, status: "todo" as const, completedAt: null };
    expect(isTaskVisible(reopened, "7_days", now)).toBe(true);
    expect(
      isTaskVisible(
        { ...reopened, status: "done", completedAt: now.toISOString() },
        "7_days",
        now,
      ),
    ).toBe(true);
  });
});
describe("shared dates, filtering and boundaries", () => {
  it("uses Tokyo date across UTC midnight and sets date-only reminders to 09:00 JST", () => {
    expect(tokyoDate(new Date("2026-09-24T15:00:00.000Z"))).toBe("2026-09-25");
    expect(reminderTime({ dueDate: "2026-09-25", dueAt: null })).toBe(
      "2026-09-25T00:00:00.000Z",
    );
    expect(
      reminderTime({ dueDate: null, dueAt: "2026-09-25T01:30:00.000Z" }),
    ).toBe("2026-09-25T01:30:00.000Z");
  });
  it("rejects impossible dates, mutually exclusive deadlines and too many attachments", () => {
    expect(
      taskFieldsSchema.safeParse({ title: "x", dueDate: "2026-02-29" }).success,
    ).toBe(false);
    expect(
      taskFieldsSchema.safeParse({ title: "x", dueDate: "2028-02-29" }).success,
    ).toBe(true);
    expect(
      taskFieldsSchema.safeParse({
        title: "x",
        dueDate: "2026-09-25",
        dueAt: "2026-09-25T00:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      taskFieldsSchema.safeParse({
        title: "x",
        attachmentIds: Array.from({ length: 6 }, (_, i) => `f${i}`),
      }).success,
    ).toBe(false);
  });
  it("applies the same task predicate to all view kinds", () => {
    const tasks = [
      task("a", "2026-09-25"),
      task("b", "2026-09-26", "done"),
      { ...task("c", null), assigneeId: null },
    ];
    for (const type of ["list", "calendar", "board"] as const) {
      const filtered = filterTasks(
        tasks,
        { ...DEFAULT_LAYOUT.views[0], type, status: "todo", assignee: "me" },
        "u",
      );
      expect(filtered.map((t) => t.id)).toEqual(["a"]);
    }
  });
  it("rejects duplicate view IDs and protects download filenames", () => {
    expect(
      layoutSchema.safeParse({
        ...DEFAULT_LAYOUT,
        views: [DEFAULT_LAYOUT.views[0], DEFAULT_LAYOUT.views[0]],
      }).success,
    ).toBe(false);
    expect(safeFileName("../a\n\r\u0000b.pdf")).toBe(".._a___b.pdf");
    expect(safeFileName("日本語.pdf")).toBe("日本語.pdf");
    expect(
      matchesFileSignature(
        "application/pdf",
        new TextEncoder().encode("<html>"),
      ),
    ).toBe(false);
    expect(
      matchesFileSignature(
        "image/png",
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      ),
    ).toBe(true);
  });
});

it("includes exactly seven Tokyo calendar days and detects timed overdue tasks", () => {
  const now = new Date("2026-09-25T03:00:00Z");
  const tasks = [
    task("today", "2026-09-25"),
    task("six", "2026-10-01"),
    task("seven", "2026-10-02"),
  ];
  expect(
    filterTasks(
      tasks,
      { ...DEFAULT_LAYOUT.views[0], period: "week" },
      "u",
      now,
    ).map((t) => t.id),
  ).toEqual(["today", "six"]);
  const timed = { ...task("late", null), dueAt: "2026-09-25T02:00:00Z" };
  expect(
    filterTasks(
      [timed],
      { ...DEFAULT_LAYOUT.views[0], period: "overdue" },
      "u",
      now,
    ),
  ).toHaveLength(1);
});

it("selects tasks without a deadline with the unset period", () => {
  const now = new Date("2026-09-25T03:00:00Z");
  const timed = { ...task("timed", null), dueAt: "2026-09-26T02:00:00Z" };
  const tasks = [task("today", "2026-09-25"), task("unset", null), timed];
  expect(
    filterTasks(
      tasks,
      { ...DEFAULT_LAYOUT.views[0], periods: ["none"] },
      "u",
      now,
    ).map((t) => t.id),
  ).toEqual(["unset"]);
  expect(
    filterTasks(
      tasks,
      { ...DEFAULT_LAYOUT.views[0], periods: ["today", "none"] },
      "u",
      now,
    ).map((t) => t.id),
  ).toEqual(["today", "unset"]);
  expect(
    viewSchema.safeParse({
      ...DEFAULT_LAYOUT.views[0],
      periods: ["today", "week", "overdue", "none"],
    }).success,
  ).toBe(true);
});

it("keeps Unicode filenames well-formed when trimming", () => {
  const name = safeFileName(`x${"🗒".repeat(100)}.pdf`);
  expect(() => encodeURIComponent(name)).not.toThrow();
});

describe("personal summary cards", () => {
  it("migrates progress in place, keeps hidden cards hidden and deduplicates status cards", () => {
    expect(normalizeSummaryCards(["overdue", "progress", "all"])).toEqual([
      "overdue",
      "todo",
      "in_progress",
      "all",
    ]);
    expect(normalizeSummaryCards(["in_progress", "progress", "todo"])).toEqual([
      "in_progress",
      "todo",
    ]);
    expect(normalizeSummaryCards(["today"])).toEqual(["today"]);
    expect(normalizeSummaryCards([])).toEqual([]);
    expect(legacySummaryCards(["todo", "today", "in_progress", "all"])).toEqual(
      ["progress", "today", "all"],
    );
    expect(
      mergeLegacySummaryCards(
        ["progress", "today", "all"],
        ["todo", "today", "in_progress", "all"],
      ),
    ).toEqual(["todo", "today", "in_progress", "all"]);
    expect(
      mergeLegacySummaryCards(["today", "progress"], ["todo", "all"]),
    ).toEqual(["today", "todo"]);
    expect(mergeLegacySummaryCards(["today"], ["todo", "all"])).toEqual([
      "today",
    ]);
    expect(mergeLegacySummaryCards(["progress"], [])).toEqual([
      "todo",
      "in_progress",
    ]);
  });
  it("counts undated statuses separately and updates counts when status changes", () => {
    const tasks = [
      task("todo", null),
      task("working", null, "in_progress"),
      task("done", null, "done"),
    ];
    expect(summarizeTasks(tasks)).toMatchObject({
      all: 3,
      todo: 1,
      in_progress: 1,
      completed: 1,
    });
    tasks[0].status = "in_progress";
    expect(summarizeTasks(tasks)).toMatchObject({
      all: 3,
      todo: 0,
      in_progress: 2,
      completed: 1,
    });
    tasks[1].status = "done";
    expect(summarizeTasks(tasks)).toMatchObject({
      all: 3,
      todo: 0,
      in_progress: 1,
      completed: 2,
    });
  });
  it("replaces the retired card in old layouts and allows every card to be hidden", () => {
    const legacy = { theme: "light", views: DEFAULT_LAYOUT.views };
    expect(layoutSchema.parse(legacy).summaryCards).toEqual(
      DEFAULT_SUMMARY_CARDS,
    );
    expect(layoutSaveSchema.parse(legacy).summaryCards).toBeUndefined();
    expect(
      layoutSchema.parse({ ...DEFAULT_LAYOUT, summaryCards: [] }).summaryCards,
    ).toEqual([]);
    expect(
      layoutSchema.parse({
        ...DEFAULT_LAYOUT,
        summaryCards: ["overdue", "upcoming"],
      }).summaryCards,
    ).toEqual(["overdue", "upcoming"]);
  });
  it("rejects unknown, repeated and excessive cards on save", () => {
    for (const summaryCards of [
      ["unknown"],
      ["today", "today"],
      Array(7).fill("all"),
    ]) {
      expect(
        layoutSaveSchema.safeParse({ ...DEFAULT_LAYOUT, summaryCards }).success,
      ).toBe(false);
    }
  });
  it("counts tomorrow through the third day without today's or completed tasks", () => {
    const now = new Date("2026-10-10T05:00:00Z");
    const tasks = [
      task("today", "2026-10-10"),
      task("tomorrow", "2026-10-11"),
      task("second", "2026-10-12", "in_progress"),
      task("third", "2026-10-13"),
      task("fourth", "2026-10-14"),
      task("late", "2026-10-09"),
      task("late-done", "2026-10-09", "done"),
      task("upcoming-done", "2026-10-11", "done"),
      task("today-done", "2026-10-10", "done"),
      task("no-deadline", null),
    ];
    expect(summarizeTasks(tasks, now)).toEqual({
      all: 10,
      today: 1,
      upcoming: 3,
      overdue: 1,
      completed: 3,
      todo: 6,
      in_progress: 1,
      progress: 30,
    });
    expect(summarizeTasks([], now)).toEqual({
      all: 0,
      today: 0,
      upcoming: 0,
      overdue: 0,
      completed: 0,
      todo: 0,
      in_progress: 0,
      progress: 0,
    });
  });
  it("uses Japan time for timed deadlines and expires them only after the deadline", () => {
    const now = new Date("2026-10-10T05:00:00Z");
    const timed = (id: string, dueAt: string): Task => ({
      ...task(id, null),
      dueAt,
    });
    const atDeadline = timed("exact", now.toISOString());
    const tasks = [
      timed("past-today", "2026-10-10T04:59:59Z"),
      atDeadline,
      timed("future-today", "2026-10-10T14:59:59Z"),
      timed("tomorrow-in-japan", "2026-10-10T15:00:00Z"),
      timed("third-night", "2026-10-13T14:59:59Z"),
      timed("fourth-in-japan", "2026-10-13T15:00:00Z"),
      {
        ...timed("completed", "2026-10-10T04:00:00Z"),
        status: "done" as const,
      },
    ];
    expect(summarizeTasks(tasks, now)).toEqual({
      all: 7,
      today: 3,
      upcoming: 2,
      overdue: 1,
      completed: 1,
      todo: 6,
      in_progress: 0,
      progress: 14,
    });
    expect(
      summarizeTasks([atDeadline], new Date(now.getTime() + 1)).overdue,
    ).toBe(1);
    const dateOnly = task("date-only", "2026-10-10");
    expect(
      summarizeTasks([dateOnly], new Date("2026-10-10T14:59:59.999Z")).overdue,
    ).toBe(0);
    expect(
      summarizeTasks([dateOnly], new Date("2026-10-10T15:00:00Z")).overdue,
    ).toBe(1);
  });
  it.each([
    ["2026-12-30T14:59:59Z", "2026-12-31", "2027-01-02", "2027-01-03"],
    ["2028-02-27T15:00:00Z", "2028-02-29", "2028-03-02", "2028-03-03"],
  ])(
    "keeps the three-day range across calendar boundaries at %s",
    (now, first, third, fourth) => {
      expect(
        summarizeTasks(
          [task("first", first), task("third", third), task("fourth", fourth)],
          new Date(now),
        ).upcoming,
      ).toBe(2);
    },
  );
});

describe("task description mark", () => {
  it("marks tasks with a non-blank description only", () => {
    expect(hasDescription({ description: "詳細メモ" })).toBe(true);
    expect(hasDescription({ description: "" })).toBe(false);
    expect(hasDescription({ description: "  \n " })).toBe(false);
    expect(hasDescription({})).toBe(false);
  });
});

describe("retired card view", () => {
  it("reads saved card views as lists and drops their task order", () => {
    const parsed = viewSchema.parse({
      ...DEFAULT_LAYOUT.views[0],
      type: "cards",
      taskOrder: ["a", "b"],
    });
    expect(parsed.type).toBe("list");
    expect(parsed).not.toHaveProperty("taskOrder");
  });
});

describe("storage size formatting", () => {
  it("formats storage sizes for the settings screen", () => {
    expect(formatStorageBytes(0)).toBe("0MB");
    expect(formatStorageBytes(300 * 1024)).toBe("0.3MB");
    expect(formatStorageBytes(320 * 1024 * 1024)).toBe("320MB");
    expect(formatStorageBytes(1073741824)).toBe("1GB");
    expect(formatStorageBytes(1610612736)).toBe("1.5GB");
  });
});
