import { afterEach, expect, it, vi } from "vitest";
import {
  emptyWidgetPayload,
  type WidgetRead,
  widgetBarSegments,
  widgetConfigLabel,
  widgetDisplayData,
  widgetDueLabel,
  widgetMonthDays,
  widgetPayload,
  widgetTimeline,
} from "../apps/native/src/lib/widgets-data";

const task = {
  id: "task-one",
  title: "原稿を確認",
  projectId: "project-one",
  projectName: "Web制作",
  projectColor: "#9580cf",
  dueDate: null,
  dueAt: "2026-10-10T15:30:00Z",
  priority: "high" as const,
};
const slot = {
  slot: 1,
  kind: "mine",
  projectId: "project-one",
  assignee: "all",
  period: "week",
  priority: "all",
  sort: "due",
  name: null,
  addButton: false,
  title: "自分のタスク",
  color: "#9580cf",
  accessRevoked: false,
  locked: false,
  tasks: [task],
  days: [],
  ranges: [],
  notes: [],
  projectName: "Web制作",
} as WidgetRead["slots"][number];
const data: WidgetRead = {
  updatedAt: "2026-10-10T10:00:00Z",
  month: "2026-10",
  slots: [slot],
};

afterEach(() => vi.useRealTimers());

it("shows the saved period, effective assignee and priority instead of a generic slot label", () => {
  expect(widgetConfigLabel(slot)).toBe("今後7日間 · 自分 · 全優先度");
  expect(
    widgetConfigLabel({
      ...slot,
      kind: "project",
      period: "all",
      assignee: "unassigned",
      priority: "high",
    }),
  ).toBe("全期間 · 担当なし · 高");
  expect(
    widgetConfigLabel({
      ...slot,
      kind: "calendar",
      period: "today",
      assignee: "all",
    }),
  ).toBe("今日 · 全員 · 全優先度");
});

it("identifies the selected project even for an empty calendar or personal list", () => {
  const empty = { ...data, slots: [{ ...slot, tasks: [] }] };
  const display = widgetDisplayData(empty, [
    { id: "project-one", name: "Web制作" },
  ]);
  expect(display.slots[0].title).toBe("自分のタスク · Web制作");
  expect(widgetPayload(display).slots[0].title).toBe("自分のタスク · Web制作");
  expect(empty.slots[0].title).toBe("自分のタスク");
});

it("does not duplicate project-widget titles or expose a revoked project's preview", () => {
  const original = {
    ...data,
    slots: [
      {
        ...slot,
        kind: "project" as const,
        title: "Web制作",
        days: [{ date: "2026-10-11", count: 2 }],
      },
    ],
  };
  expect(
    widgetDisplayData(original, [{ id: "project-one", name: "Web制作" }])
      .slots[0].title,
  ).toBe("Web制作");
  const revoked = widgetDisplayData(original, []);
  expect(revoked.slots[0]).toMatchObject({
    title: "プロジェクトを選択",
    accessRevoked: true,
    tasks: [],
    days: [],
  });
  expect(JSON.stringify(widgetPayload(revoked))).not.toContain("Web制作");
  expect(JSON.stringify(widgetPayload(revoked))).not.toContain("原稿を確認");
  expect(widgetPayload(revoked).slots[0].configLabel).toBe(
    "プロジェクトを選び直してください",
  );
});

it("filters foreign tasks from an all-project preview and honors confirmed revocation", () => {
  const all = {
    ...data,
    slots: [
      {
        ...slot,
        projectId: null,
        tasks: [
          task,
          {
            ...task,
            id: "foreign-task",
            projectId: "foreign",
            title: "非公開のタイトル",
          },
        ],
      },
    ],
  };
  const display = widgetDisplayData(all, [
    { id: "project-one", name: "Web制作" },
  ]);
  expect(display.slots[0].tasks).toEqual([task]);
  const revoked = widgetDisplayData(
    { ...data, slots: [{ ...slot, accessRevoked: true }] },
    [{ id: "project-one", name: "Web制作" }],
  );
  expect(revoked.slots[0].tasks).toEqual([]);
  expect(revoked.slots[0].title).toBe("自分のタスク");
});

it("passes a memo widget's memos to the widget without tasks or task filters", () => {
  const memo = {
    ...data,
    slots: [
      {
        ...slot,
        kind: "notes" as const,
        projectId: null,
        title: "メモ",
        notes: [
          {
            id: "note-1",
            title: "買い物",
            preview: "牛乳",
            updatedAt: "2026-10-10T09:00:00Z",
          },
        ],
      },
    ],
  };
  const payload = widgetPayload(widgetDisplayData(memo, []));
  expect(payload.slots[0]).toMatchObject({
    kind: "notes",
    available: true,
    title: "メモ",
    configLabel: "更新が新しい順",
    tasks: [],
    notes: [{ id: "note-1", title: "買い物", preview: "牛乳" }],
  });
  expect(widgetPayload(data).slots[0].notes).toEqual([]);
  expect(payload.slots[0].addButton).toBe(false);
  const withButton = {
    ...memo,
    slots: [{ ...memo.slots[0], addButton: true }],
  };
  expect(widgetPayload(withButton).slots[0].addButton).toBe(true);
  // Only a memo widget can carry the add button.
  expect(
    widgetPayload({ ...data, slots: [{ ...slot, addButton: true }] }).slots[0]
      .addButton,
  ).toBe(false);
});

it("drops a revoked calendar's start-to-deadline ranges along with its tasks", () => {
  const calendar = {
    ...data,
    slots: [
      {
        ...slot,
        kind: "calendar" as const,
        ranges: [
          { id: "range", start: "2026-10-12", end: "2026-10-14", done: false },
        ],
      },
    ],
  };
  const revoked = widgetDisplayData(calendar, []);
  expect(revoked.slots[0].ranges).toEqual([]);
  expect(widgetPayload(revoked).slots[0].ranges).toEqual([]);
});

it("keeps independent slots, Tokyo dates, daily totals, the 24-hour freshness and the 7-day lifetime", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-10T10:00:00Z"));
  const snapshot = widgetPayload({
    ...data,
    slots: [
      slot,
      {
        ...slot,
        slot: 4,
        title: "カレンダー",
        kind: "calendar",
        period: "month",
        days: [{ date: "2026-10-11", count: 25 }],
      },
    ],
  });
  expect(snapshot.slots.map((item) => item.slot)).toEqual([1, 4]);
  expect(snapshot.slots[0].tasks[0].dueDate).toBe("2026-10-11");
  expect(snapshot.slots[1].days).toHaveLength(35);
  expect(snapshot.slots[1].monthLabel).toBe("2026年10月");
  expect(
    snapshot.slots[1].days.find((day) => day.date === "2026-10-11")?.count,
  ).toBe(25);
  expect(snapshot.slots[1].tasks).toEqual([]);
  expect(snapshot.staleAt).toBe(Date.now() + 86400000);
  expect(snapshot.expiresAt).toBe(Date.now() + 7 * 86400000);
  expect(snapshot.staleLabel).toBe("");
  expect(emptyWidgetPayload()).toMatchObject({
    staleAt: 0,
    expiresAt: 0,
    slots: [],
  });
});

it("plans the iOS timeline: each Tokyo midnight, the stale label and the end", () => {
  vi.useFakeTimers();
  // 19:00 in Tokyo.
  vi.setSystemTime(new Date("2026-10-10T10:00:00Z"));
  const now = Date.now();
  const payload = widgetPayload({
    ...data,
    updatedAt: "2026-10-10T10:00:00.000Z",
    slots: [
      {
        ...slot,
        tasks: Array.from({ length: 5 }, (_, index) => ({
          ...slot.tasks[0],
          id: `task-${index}`,
        })),
      },
      { ...slot, slot: 2, kind: "calendar", period: "month", days: [] },
    ],
  });
  const timeline = widgetTimeline(payload, now);
  const at = (iso: string) =>
    timeline.find((entry) => entry.date.toISOString() === iso)?.props;
  const today = (iso: string) =>
    at(iso)
      ?.slots[1].days.filter((day) => day.isToday)
      .map((day) => day.date);

  // Now, seven midnights, the stale moment and the end.
  expect(timeline).toHaveLength(10);
  const times = timeline.map((entry) => entry.date.getTime());
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(times[0]).toBe(now);

  expect(at("2026-10-10T10:00:00.000Z")?.staleLabel).toBe("");
  // Midnight in Tokyo moves the highlighted day before the label appears.
  expect(at("2026-10-10T15:00:00.000Z")?.staleLabel).toBe("");
  expect(today("2026-10-10T10:00:00.000Z")).toEqual(["2026-10-10"]);
  expect(today("2026-10-10T15:00:00.000Z")).toEqual(["2026-10-11"]);
  expect(at("2026-10-11T10:00:00.000Z")?.staleLabel).toBe("10/10 19:00 時点");
  expect(today("2026-10-16T15:00:00.000Z")).toEqual(["2026-10-17"]);
  expect(timeline.at(-1)).toEqual({
    date: new Date(now + 7 * 86400000),
    props: emptyWidgetPayload(),
  });
  // Repeated entries keep only the rows the iOS widget draws.
  expect(timeline[0].props.slots[0].tasks).toHaveLength(3);
});

it("shows a Monday-first full month including overdue dates and the last day", () => {
  const days = widgetMonthDays(
    [
      { date: "2026-09-28", count: 50 },
      { date: "2026-10-01", count: 2 },
      { date: "2026-10-31", count: 100 },
      { date: "2026-11-01", count: 50 },
    ],
    "2026-10-10",
  );
  expect(days).toHaveLength(35);
  expect(days[0]).toMatchObject({
    date: "2026-09-28",
    count: 0,
    inMonth: false,
  });
  expect(days.at(-1)).toMatchObject({
    date: "2026-11-01",
    count: 0,
    inMonth: false,
  });
  expect(days.filter((day) => day.inMonth)).toHaveLength(31);
  expect(days.find((day) => day.date === "2026-10-01")?.count).toBe(2);
  expect(days.find((day) => day.date === "2026-10-31")?.count).toBe(100);
  expect(days.filter((day) => day.isToday).map((day) => day.date)).toEqual([
    "2026-10-10",
  ]);
});

it.each([
  ["2027-02-01", 28, 28],
  ["2024-02-29", 35, 29],
  ["2026-08-31", 42, 31],
  ["2026-12-31", 35, 31],
])(
  "lays out %s without dropping or duplicating dates",
  (today, cells, days) => {
    const grid = widgetMonthDays([], today as string);
    expect(grid).toHaveLength(cells as number);
    expect(grid.filter((day) => day.inMonth)).toHaveLength(days as number);
    expect(new Set(grid.map((day) => day.date)).size).toBe(cells);
    expect(new Date(`${grid[0].date}T00:00:00Z`).getUTCDay()).toBe(1);
  },
);

it("uses the Tokyo month at the UTC month boundary", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-31T15:30:00Z"));
  const payload = widgetPayload({
    ...data,
    slots: [{ ...slot, kind: "calendar" }],
  });
  expect(payload.slots[0].monthLabel).toBe("2026年11月");
  expect(
    payload.slots[0].days.find((day) => day.date === "2026-11-01")?.isToday,
  ).toBe(true);
});

it("labels each task with its deadline, including the time when one is set", () => {
  expect(widgetDueLabel("2026-10-24", null)).toBe("10/24");
  expect(widgetDueLabel(null, "2026-10-10T15:30:00Z")).toBe("10/11 00:30");
  expect(widgetDueLabel(null, null)).toBe("");
  const payload = widgetPayload({
    ...data,
    slots: [
      {
        ...slot,
        tasks: [
          task,
          { ...task, id: "task-two", dueAt: null, dueDate: "2026-10-12" },
          { ...task, id: "task-three", dueAt: null, dueDate: null },
        ],
      },
    ],
  });
  expect(payload.slots[0].tasks.map((item) => item.dueLabel)).toEqual([
    "10/11 00:30",
    "10/12",
    "",
  ]);
});

it("carries the display theme and the undated period label to the widget", () => {
  expect(widgetPayload(data).theme).toBe("system");
  expect(widgetPayload({ ...data, theme: "dark" }).theme).toBe("dark");
  expect(widgetDisplayData(data, [], "light").theme).toBe("light");
  expect(widgetConfigLabel({ ...slot, period: "none" })).toBe(
    "期限未設定 · 自分 · 全優先度",
  );
});

it("sends the chosen order and up to 50 tasks to the scrolling widget", () => {
  const many = Array.from({ length: 60 }, (_, index) => ({
    ...task,
    id: `task-${index}`,
  }));
  const payload = widgetPayload({
    ...data,
    slots: [{ ...slot, sort: "priority", tasks: many }],
  });
  expect(payload.slots[0].config.sort).toBe("priority");
  expect(payload.slots[0].tasks).toHaveLength(50);
  expect(payload.slots[0].tasks[0].id).toBe("task-0");
});

it("uses the custom widget name as the title without appending the project", () => {
  const named = { ...slot, name: "今週やること" };
  const display = widgetDisplayData({ ...data, slots: [named] }, [
    { id: "project-one", name: "Web制作" },
  ]);
  expect(display.slots[0].title).toBe("自分のタスク");
  const fromServer = { ...named, title: "今週やること" };
  const shown = widgetDisplayData({ ...data, slots: [fromServer] }, [
    { id: "project-one", name: "Web制作" },
  ]);
  expect(shown.slots[0].title).toBe("今週やること");
  expect(widgetPayload(shown).slots[0].name).toBe("今週やること");
  expect(widgetPayload(data).slots[0].name).toBe("");
  // A revoked project keeps the custom name so the widget is still recognisable.
  const revoked = widgetDisplayData({ ...data, slots: [fromServer] }, []);
  expect(revoked.slots[0].title).toBe("今週やること");
});

it("sends each task's priority label, leaving unset priorities blank", () => {
  const payload = widgetPayload({
    ...data,
    slots: [
      {
        ...slot,
        tasks: [
          task,
          { ...task, id: "task-none", priority: "none" },
          { ...task, id: "task-urgent", priority: "urgent" },
        ],
      },
    ],
  });
  expect(
    payload.slots[0].tasks.map((item) => [item.priority, item.priorityLabel]),
  ).toEqual([
    ["high", "高"],
    ["none", ""],
    ["urgent", "緊急"],
  ]);
});

it("tells the widget to drop checked tasks only when completed tasks hide immediately", () => {
  expect(widgetPayload(data).hideCompleted).toBe(false);
  expect(
    widgetPayload(widgetDisplayData(data, [], undefined, "immediate"))
      .hideCompleted,
  ).toBe(true);
  for (const visibility of ["keep", "7_days", "1_month", "3_months"] as const)
    expect(
      widgetPayload(widgetDisplayData(data, [], undefined, visibility))
        .hideCompleted,
    ).toBe(false);
});

it("cuts start-to-deadline bars per week and stacks overlapping ones in lanes", () => {
  const week = Array.from({ length: 7 }, (_, i) => `2026-10-${12 + i}`);
  expect(
    widgetBarSegments(
      [
        { start: "2026-10-05", end: "2026-10-13", done: false },
        { start: "2026-10-13", end: "2026-10-15", done: true },
        { start: "2026-10-14", end: "2026-10-25", done: false },
        // Overlaps both lanes, so it has no lane left and is left out.
        { start: "2026-10-14", end: "2026-10-15", done: false },
        // Starts after the second lane frees up and reuses it.
        { start: "2026-10-16", end: "2026-10-17", done: false },
        { start: "2026-11-01", end: "2026-11-03", done: false },
      ],
      week,
      2,
    ),
  ).toEqual([
    { lane: 0, from: 0, to: 1, starts: false, ends: true, done: false },
    { lane: 1, from: 1, to: 3, starts: true, ends: true, done: true },
    { lane: 0, from: 2, to: 6, starts: true, ends: false, done: false },
    { lane: 1, from: 4, to: 5, starts: true, ends: true, done: false },
  ]);
  const calendarSlot = {
    ...slot,
    kind: "calendar" as const,
    ranges: [
      { id: "task-one", start: "2026-10-12", end: "2026-10-14", done: false },
    ],
  };
  expect(
    widgetPayload({ ...data, slots: [calendarSlot] }).slots[0].ranges,
  ).toEqual([{ start: "2026-10-12", end: "2026-10-14", done: false }]);
  expect(
    widgetPayload({ ...data, slots: [{ ...calendarSlot, kind: "mine" }] })
      .slots[0].ranges,
  ).toEqual([]);
});

const lockedTitle = "プラスで使えます";
const savedContent = {
  ...slot,
  title: lockedTitle,
  name: "請求の締切",
  addButton: true,
  locked: true,
  days: [{ date: "2026-10-11", count: 2 }],
  ranges: [
    { id: "range", start: "2026-10-12", end: "2026-10-14", done: false },
  ],
  notes: [
    {
      id: "note-1",
      title: "買い物",
      preview: "牛乳",
      updatedAt: "2026-10-10T09:00:00Z",
    },
  ],
};

it.each(["mine", "calendar", "project", "notes"] as const)(
  "locked の表示枠（%s）は、名前やプロジェクト名を付けず「プラスで使えます」と出す",
  (kind) => {
    const locked = { ...data, slots: [{ ...savedContent, kind }] };
    // The project may be joined, or lost since the slot was saved.
    for (const projects of [[{ id: "project-one", name: "Web制作" }], []]) {
      const shown = widgetPayload(widgetDisplayData(locked, projects)).slots[0];
      expect(shown).toMatchObject({
        slot: 1,
        title: lockedTitle,
        name: "",
        available: true,
        addButton: false,
        tasks: [],
        days: [],
        ranges: [],
        notes: [],
      });
      // The placed widgets head a calendar with its month instead of the title.
      expect(shown.kind).toBe(kind === "calendar" ? "mine" : kind);
      expect(shown.config).toMatchObject({ kind, projectId: "project-one" });
      expect(shown.configLabel).toBe("");
      expect(JSON.stringify(shown)).not.toMatch(
        /Web制作|請求の締切|原稿を確認|買い物/,
      );
    }
  },
);

it("古いサーバーの応答（locked が無い）でも、今までどおり表示する", () => {
  const { locked: _locked, ...older } = slot;
  const read = {
    ...data,
    slots: [older, { ...older, slot: 2, kind: "calendar" }],
  } as unknown as WidgetRead;
  const shown = widgetPayload(
    widgetDisplayData(read, [{ id: "project-one", name: "Web制作" }]),
  ).slots;
  expect(shown[0]).toMatchObject({
    kind: "mine",
    title: "自分のタスク · Web制作",
    tasks: [{ id: "task-one" }],
  });
  expect(shown[1].kind).toBe("calendar");
  expect(shown[1].days.length).toBeGreaterThan(0);
  expect(widgetPayload(widgetDisplayData(read, [])).slots[0]).toMatchObject({
    available: false,
    configLabel: "プロジェクトを選び直してください",
  });
});
