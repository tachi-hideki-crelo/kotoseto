import { readFileSync } from "node:fs";
import { transformSync } from "@babel/core";
import { expect, it, vi } from "vitest";
import {
  type WidgetRead,
  widgetMonthDays,
} from "../apps/native/src/lib/widgets-data";

const fake = vi.hoisted(() => ({
  render: null as null | ((props: unknown, environment: unknown) => unknown),
  timelines: [] as { date: Date; props: unknown }[][],
  snapshots: [] as unknown[],
}));

vi.mock("expo-widgets", () => ({
  createWidget: (_name: string, render: typeof fake.render) => {
    fake.render = render;
    return {
      updateTimeline: (entries: { date: Date; props: unknown }[]) =>
        fake.timelines.push(entries),
      updateSnapshot: (props: unknown) => fake.snapshots.push(props),
    };
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("@expo/ui/swift-ui", () => ({
  Text: "Text",
  HStack: "HStack",
  VStack: "VStack",
}));
vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  background: () => ({}),
  clipShape: () => ({}),
  containerBackground: () => ({}),
  font: () => ({}),
  foregroundStyle: () => ({}),
  frame: () => ({}),
  widgetURL: () => ({}),
}));

it("renders the iOS widget placeholder before any timeline exists", async () => {
  await import("../apps/native/src/lib/widgets.ios");
  expect(fake.render).toBeTypeOf("function");
  const layout = fake.render?.(
    {},
    { configuration: { slot: "slotOne" }, widgetFamily: "systemSmall" },
  );
  expect(JSON.stringify(layout)).toContain("アプリを開いて同期してください");
});

function nullPaths(value: unknown, path = "props"): string[] {
  if (value === null || value === undefined) return [path];
  if (Array.isArray(value))
    return value.flatMap((item, index) => nullPaths(item, `${path}[${index}]`));
  if (typeof value === "object")
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, item]) => nullPaths(item, `${path}.${key}`),
    );
  return [];
}

it("stores widget props without null, which iOS UserDefaults rejects", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.ios");
  fake.timelines.length = 0;
  fake.snapshots.length = 0;
  await widgets.publishWidgets({
    updatedAt: "2026-10-29T08:00:00Z",
    slots: [
      {
        slot: 1,
        kind: "mine",
        projectId: null,
        assignee: "me",
        period: "week",
        priority: "all",
        name: null,
        addButton: false,
        title: "自分のタスク",
        // An older cached read can lack a field entirely.
        sort: undefined,
        color: "#9580cf",
        accessRevoked: false,
        tasks: [
          {
            id: "task-one",
            title: "原稿を確認",
            projectId: "project-one",
            projectName: "Web制作",
            projectColor: "#9580cf",
            dueDate: null,
            dueAt: null,
            priority: null,
          },
        ],
        days: [],
        ranges: [],
        notes: [],
      },
    ],
  } as unknown as WidgetRead);
  await widgets.clearWidgets();
  const stored = [
    ...fake.timelines.flat().map((entry) => entry.props),
    ...fake.snapshots,
  ];
  expect(stored.length).toBeGreaterThan(0);
  expect(stored.flatMap((props) => nullPaths(props))).toEqual([]);
  const text = visibleText(
    isolatedWidgetRender()(fake.timelines[0]?.[0]?.props, {
      configuration: { slot: "slotOne" },
      widgetFamily: "systemMedium",
    }),
  );
  expect(text).toContain("原稿を確認");
});

function widgetFunction(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const node = value as Record<string, unknown>;
  if (node.type === "CallExpression" && Array.isArray(node.arguments)) {
    const [name, render] = node.arguments as Record<string, unknown>[];
    if (
      name?.value === "KotosetoWidget" &&
      render?.type === "TemplateLiteral" &&
      Array.isArray(render.quasis)
    ) {
      const first = render.quasis[0] as Record<string, unknown>;
      const contents = first?.value as Record<string, unknown> | undefined;
      if (typeof contents?.cooked === "string") return contents.cooked;
    }
  }
  for (const child of Object.values(node)) {
    const found = widgetFunction(child);
    if (found) return found;
  }
  return null;
}

function isolatedWidgetRender() {
  const source = readFileSync(
    new URL("../apps/native/src/lib/widgets.ios.tsx", import.meta.url),
    "utf8",
  );
  const output = transformSync(source, {
    filename: "apps/native/src/lib/widgets.ios.tsx",
    presets: [["babel-preset-expo", { jsxImportSource: "@expo/ui/swift-ui" }]],
    configFile: false,
    ast: true,
  });
  const functionSource = widgetFunction(output?.ast);
  expect(functionSource).toBeTypeOf("string");
  if (!functionSource) throw new Error("Widget function not transformed");
  const element = (type: unknown, props: unknown) => ({ type, props });
  const modifiers = [
    "background",
    "clipShape",
    "containerBackground",
    "font",
    "foregroundStyle",
    "frame",
    "widgetURL",
  ];
  return new Function(
    "_jsx",
    "_jsxs",
    "VStack",
    "Text",
    "HStack",
    ...modifiers,
    `return (${functionSource});`,
  )(
    element,
    element,
    "VStack",
    "Text",
    "HStack",
    ...modifiers.map((name) => (...args: unknown[]) => ({ name, args })),
  ) as (props: unknown, environment: unknown) => unknown;
}

it("renders the isolated Babel-transformed iOS placeholder", () => {
  const render = isolatedWidgetRender();
  const layout = render(
    {},
    { configuration: { slot: "slotOne" }, widgetFamily: "systemSmall" },
  );
  expect(JSON.stringify(layout)).toContain("アプリを開いて同期してください");
});

function visibleText(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(visibleText);
  if (!value || typeof value !== "object") return [];
  const element = value as { type?: string; props?: { children?: unknown } };
  if (element.type === "Text") return [String(element.props?.children ?? "")];
  return visibleText(element.props?.children);
}

it("renders the month and dots in the isolated widget runtime without task text or update metadata", () => {
  const render = isolatedWidgetRender();
  const payload = {
    updatedLabel: "非表示の更新日時",
    expiresAt: Date.now() + 86400000,
    slots: [
      {
        slot: 1,
        title: "カレンダー",
        kind: "calendar",
        monthLabel: "2026年10月",
        configLabel: "全期間 · 全員 · 未設定",
        tasks: [{ id: "task-one", title: "本文は非表示" }],
        days: widgetMonthDays(
          [{ date: "2026-10-09", count: 100 }],
          "2026-10-10",
        ),
      },
    ],
  };
  const text = visibleText(
    render(payload, {
      configuration: { slot: "slotOne" },
      widgetFamily: "systemLarge",
    }),
  );
  expect(text[0]).toBe("2026年10月");
  expect(text.filter((label) => label === "●")).toHaveLength(1);
  expect(text.join(" ")).not.toMatch(/本文|更新日時|全期間|全員|未設定|100/);
  expect(text).toContain("31");
  expect(
    visibleText(
      render(payload, {
        configuration: { slot: "slotOne" },
        widgetFamily: "systemSmall",
      }),
    ),
  ).toContain("カレンダーは大きいサイズで追加してください");
});

function modifierArgs(value: unknown, name: string): unknown[] {
  if (Array.isArray(value))
    return value.flatMap((item) => modifierArgs(item, name));
  if (!value || typeof value !== "object") return [];
  const node = value as {
    props?: {
      modifiers?: { name: string; args: unknown[] }[];
      children?: unknown;
    };
  };
  return [
    ...(node.props?.modifiers ?? [])
      .filter((item) => item.name === name)
      .map((item) => item.args[0]),
    ...modifierArgs(node.props?.children, name),
  ];
}

it("colors the iOS widget like the Android widget for the app theme and system scheme", () => {
  const render = isolatedWidgetRender();
  const colors = (theme: string, colorScheme: string) => {
    const layout = render(
      { theme, expiresAt: Date.now() + 86400000, slots: [] },
      {
        configuration: { slot: "slotOne" },
        widgetFamily: "systemSmall",
        colorScheme,
      },
    );
    return {
      title: modifierArgs(layout, "foregroundStyle")[0],
      background: modifierArgs(layout, "containerBackground")[0],
    };
  };
  // Dark day cells must stand out from the widget background, as on Android.
  const darkCalendar = render(
    {
      theme: "dark",
      expiresAt: Date.now() + 86400000,
      slots: [
        {
          slot: 1,
          title: "カレンダー",
          kind: "calendar",
          monthLabel: "2026年10月",
          tasks: [],
          days: widgetMonthDays([], "2026-10-10"),
        },
      ],
    },
    { configuration: { slot: "slotOne" }, widgetFamily: "systemLarge" },
  );
  expect(modifierArgs(darkCalendar, "background")).not.toContain("#252a3c");
  const light = { title: "#29334f", background: "#e9e6f0" };
  const dark = { title: "#edf0ff", background: "#252a3c" };
  expect(colors("system", "light")).toEqual(light);
  expect(colors("system", "dark")).toEqual(dark);
  expect(colors("light", "dark")).toEqual(light);
  expect(colors("dark", "light")).toEqual(dark);
});

it("lists memo titles on an iOS memo widget instead of the empty task message", () => {
  const render = isolatedWidgetRender();
  const memo = {
    slot: 1,
    title: "メモ",
    kind: "notes",
    monthLabel: "",
    configLabel: "更新が新しい順",
    tasks: [],
    days: [],
    notes: [
      { id: "n1", title: "買い物", preview: "牛乳" },
      { id: "n2", title: "会議メモ", preview: "" },
    ],
  };
  const environment = {
    configuration: { slot: "slotOne" },
    widgetFamily: "systemMedium",
  };
  const text = visibleText(
    render({ expiresAt: Date.now() + 86400000, slots: [memo] }, environment),
  );
  expect(text).toEqual(["メモ", "買い物", "会議メモ"]);
  expect(
    visibleText(
      render(
        { expiresAt: Date.now() + 86400000, slots: [{ ...memo, notes: [] }] },
        environment,
      ),
    ),
  ).toContain("メモはありません");
});

it("gives every widget setting row a theme text color so it stays readable in dark mode", () => {
  const source = readFileSync("apps/native/src/app/widgets.tsx", "utf8");
  // A bare Text falls back to black, which disappears on the dark background.
  expect(source).not.toContain("<Text>");
  expect(source).toContain("optionText: { color: colors.foreground }");
});

it("adds the time of the last sync only to stale iOS content", () => {
  const render = isolatedWidgetRender();
  const text = (staleLabel: string, expiresAt = Date.now() + 86400000) =>
    visibleText(
      render(
        {
          expiresAt,
          staleLabel,
          slots: [
            {
              slot: 1,
              title: "自分のタスク",
              kind: "mine",
              tasks: [{ id: "t1", title: "原稿を確認" }],
              days: [],
              notes: [],
            },
          ],
        },
        {
          configuration: { slot: "slotOne" },
          widgetFamily: "systemSmall",
        },
      ),
    );
  expect(text("")).toEqual(["自分のタスク", "原稿を確認"]);
  expect(text("10/10 19:00 時点")).toEqual([
    "自分のタスク",
    "原稿を確認",
    "10/10 19:00 時点",
  ]);
  expect(text("10/10 19:00 時点", 0)).toEqual([
    "コトセト",
    "アプリを開いて同期してください",
  ]);
});

it("shows no sync time on an iOS calendar that has no days to show", () => {
  const render = isolatedWidgetRender();
  const text = (days: unknown[]) =>
    visibleText(
      render(
        {
          expiresAt: Date.now() + 86400000,
          staleLabel: "10/10 19:00 時点",
          slots: [
            {
              slot: 1,
              title: "カレンダー",
              kind: "calendar",
              monthLabel: "2026年10月",
              tasks: [],
              days,
            },
          ],
        },
        { configuration: { slot: "slotOne" }, widgetFamily: "systemLarge" },
      ),
    );
  expect(text([])).not.toContain("10/10 19:00 時点");
  expect(text(widgetMonthDays([], "2026-10-10"))).toContain("10/10 19:00 時点");
});
