import { expect, it, vi } from "vitest";
import { WidgetPreview } from "../apps/native/src/components/WidgetPreview";
import {
  type WidgetPayload,
  widgetMonthDays,
} from "../apps/native/src/lib/widgets-data";

vi.mock("react-native", () => ({
  Text: "Text",
  View: "View",
  StyleSheet: { create: (styles: unknown) => styles },
}));

// The preview reads the app theme through hooks; render it as a plain function.
vi.mock("../apps/native/src/lib/theme", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../apps/native/src/lib/theme")>();
  return {
    ...actual,
    useThemedStyles: (
      factory: (colors: typeof actual.lightColors) => unknown,
    ) => ({
      colors: actual.lightColors,
      styles: factory(actual.lightColors),
    }),
  };
});

// Only text rendered on screen; accessibility labels and props stay separate.
function texts(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(texts);
  if (!value || typeof value !== "object") return [];
  const element = value as {
    type?: string;
    props?: { children?: unknown };
  };
  if (element.type === "Text") return [String(element.props?.children ?? "")];
  return texts(element.props?.children);
}

const calendar: WidgetPayload["slots"][number] = {
  slot: 1,
  title: "カレンダー · Web制作",
  name: "",
  kind: "calendar",
  available: true,
  config: {
    kind: "calendar",
    projectId: null,
    assignee: "all",
    period: "all",
    priority: "all",
    sort: "due",
  },
  configLabel: "全期間 · 全員 · 未設定",
  monthLabel: "2026年10月",
  tasks: [
    {
      id: "one",
      title: "タスク本文は表示しない",
      dueDate: "2026-10-09",
      dueLabel: "10/9",
      priority: "high",
      priorityLabel: "高",
    },
  ],
  days: widgetMonthDays([{ date: "2026-10-09", count: 100 }], "2026-10-10"),
  ranges: [],
  notes: [],
  addButton: false,
};

it("previews a full month with weekday headings and no slot, filters, task text or totals", () => {
  const rendered = WidgetPreview({ slot: calendar });
  const visible = texts(rendered);
  expect(visible[0]).toBe("2026年10月");
  expect(visible.slice(1, 8)).toEqual([
    "月",
    "火",
    "水",
    "木",
    "金",
    "土",
    "日",
  ]);
  expect(visible.slice(8)).toHaveLength(35);
  for (const hidden of [
    "表示枠",
    "全期間",
    "全員",
    "未設定",
    "100",
    "タスク本文",
  ])
    expect(visible.join(" ")).not.toContain(hidden);
});

it("keeps the task title while omitting configuration from a task preview", () => {
  const visible = texts(WidgetPreview({ slot: { ...calendar, kind: "mine" } }));
  expect(visible).toContain("カレンダー · Web制作");
  expect(visible.join(" ")).toContain("タスク本文は表示しない");
  expect(visible.join(" ")).not.toContain("全期間");
  expect(visible.join(" ")).not.toContain("表示枠");
});

it("shows each task's deadline next to its title", () => {
  const visible = texts(WidgetPreview({ slot: { ...calendar, kind: "mine" } }));
  expect(visible.join(" ")).toContain("10/9");
});

it("shows a set priority next to the task and a calendar's custom name above the month", () => {
  const tasks = texts(WidgetPreview({ slot: { ...calendar, kind: "mine" } }));
  expect(tasks.join(" ")).toContain("優先度 高");
  const unset = texts(
    WidgetPreview({
      slot: {
        ...calendar,
        kind: "mine",
        tasks: [{ ...calendar.tasks[0], priority: "none", priorityLabel: "" }],
      },
    }),
  );
  expect(unset.join(" ")).not.toContain("優先度");
  const named = texts(WidgetPreview({ slot: { ...calendar, name: "締切" } }));
  expect(named.slice(0, 2)).toEqual(["締切", "2026年10月"]);
});

it("draws a bar for each task with a start and a deadline", () => {
  const labels = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(labels);
    if (!value || typeof value !== "object") return [];
    const props = (value as { props?: Record<string, unknown> }).props ?? {};
    return [
      ...(typeof props.accessibilityLabel === "string"
        ? [props.accessibilityLabel]
        : []),
      ...labels(props.children),
    ];
  };
  const bars = labels(
    WidgetPreview({
      slot: {
        ...calendar,
        ranges: [
          { start: "2026-10-05", end: "2026-10-08", done: false },
          { start: "2026-10-07", end: "2026-10-13", done: true },
        ],
      },
    }),
  ).filter((label) => label === "開始から期限までの期間");
  // The second range crosses a week, so it is drawn in two pieces.
  expect(bars).toHaveLength(3);
});

it("lists memo titles and previews in a memo widget preview", () => {
  const memo = {
    ...calendar,
    kind: "notes" as const,
    tasks: [],
    notes: [
      { id: "n1", title: "買い物", preview: "牛乳 卵" },
      { id: "n2", title: "会議メモ", preview: "" },
    ],
  };
  const visible = texts(WidgetPreview({ slot: memo })).join(" ");
  expect(visible).toContain("買い物");
  expect(visible).toContain("牛乳 卵");
  expect(visible).toContain("会議メモ");
  expect(visible).not.toContain("2026年10月");
  expect(
    texts(WidgetPreview({ slot: { ...memo, notes: [] } })).join(" "),
  ).toContain("メモはありません");
  expect(visible).not.toContain("メモを追加");
  expect(
    texts(WidgetPreview({ slot: { ...memo, addButton: true } })),
  ).toContain("＋ メモを追加");
});
