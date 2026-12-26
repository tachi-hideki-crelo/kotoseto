import { createRequire } from "node:module";
import type { Notification, Plan, Snapshot } from "@taskroom/shared";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUT } from "../packages/shared/src";

type Props = { children?: ReactNode; onPress?: () => void };
const state = vi.hoisted(() => ({
  index: 0,
  values: [] as unknown[],
  buttons: new Map<string, () => void>(),
  // What the home shows below its header.
  shown: { views: [] as string[], chat: null as string | null },
  selected: null as string | null,
  snapshot: null as unknown,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
  useMemo: (create: () => unknown) => create(),
  useRef: <T>(initial: T) => ({ current: initial }),
  useState: <T>(initial: T | (() => T)) => {
    const index = state.index++;
    if (!(index in state.values))
      state.values[index] =
        typeof initial === "function" ? (initial as () => T)() : initial;
    return [
      state.values[index],
      (next: T | ((previous: T) => T)) => {
        state.values[index] =
          typeof next === "function"
            ? (next as (previous: T) => T)(state.values[index] as T)
            : next;
      },
    ];
  },
}));
function host({ children }: Props) {
  return createElement("div", {}, children);
}
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return `${node}`;
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node)
    return textOf((node.props as Props).children);
  return "";
}
const nothing = () => null;
vi.mock("react-native", () => ({
  ActivityIndicator: nothing,
  Alert: { alert: vi.fn() },
  Animated: { View: host },
  Image: nothing,
  Platform: { OS: "android" },
  Pressable: (props: Props) => {
    if (props.onPress) state.buttons.set(textOf(props.children), props.onPress);
    return createElement(host, {}, props.children);
  },
  RefreshControl: nothing,
  ScrollView: host,
  StyleSheet: { create: <T>(styles: T) => styles },
  Text: host,
  View: host,
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("expo-router", () => ({
  router: { push: vi.fn(), setParams: vi.fn() },
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
}));
vi.mock("../apps/native/src/components/AuthPanel", () => ({
  AuthPanel: nothing,
}));
vi.mock("../apps/native/src/components/BottomNavigation", () => ({
  BottomNavigation: nothing,
}));
vi.mock("../apps/native/src/components/CompletedTaskHistory", () => ({
  CompletedTaskHistory: nothing,
}));
vi.mock("../apps/native/src/components/FirstProjectPrompt", () => ({
  FirstProjectPrompt: nothing,
}));
vi.mock("../apps/native/src/components/InvitationNotice", () => ({
  InvitationNotice: nothing,
}));
vi.mock("../apps/native/src/components/MobileDrag", () => ({
  DragHandle: host,
  DragScrollView: host,
  DragTargetView: host,
  MobileDragProvider: host,
  useDragActive: () => false,
  useDragOrder: (_kind: string, _scope: string, ids: string[]) => ids,
}));
vi.mock("../apps/native/src/components/ModalSheet", () => ({
  ModalSheet: host,
}));
vi.mock("../apps/native/src/components/MonthCalendar", () => ({
  MonthCalendar: nothing,
}));
vi.mock("../apps/native/src/components/Notes", () => ({ Notes: nothing }));
vi.mock("../apps/native/src/components/ProjectSelector", () => ({
  ProjectSelector: ({ selectedId }: { selectedId: string | null }) => {
    state.selected = selectedId;
    return null;
  },
}));
vi.mock("../apps/native/src/components/SettingsMenu", () => ({
  MenuIcon: nothing,
}));
vi.mock("../apps/native/src/components/TaskCollectionSheet", () => ({
  SUMMARY_LABELS: {},
  TaskCollectionSheet: nothing,
}));
vi.mock("../apps/native/src/components/TaskItem", () => ({
  TaskItem: nothing,
}));
vi.mock("../apps/native/src/components/TaskView", () => ({
  TaskView: ({ view }: { view: { id: string } }) => {
    state.shown.views.push(view.id);
    return null;
  },
}));
vi.mock("../apps/native/src/components/ThreadChat", () => ({
  emptyNativeChatDraft: {},
  ThreadChat: ({ project }: { project: { id: string } }) => {
    state.shown.chat = project.id;
    return null;
  },
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { notifications: { read: vi.fn(async () => {}) } },
  errorMessage: String,
}));
vi.mock("../apps/native/src/lib/columns-context", () => ({
  useColumns: () => ({ columns: 1, wide: false, columnsForView: () => 1 }),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    styles: create({}),
    colors: {},
  }),
}));
vi.mock("../apps/native/src/lib/use-keyboard-visible", () => ({
  useKeyboardVisible: () => false,
}));
vi.mock("../apps/native/src/lib/use-scroll-header", () => ({
  useScrollHeader: () => ({ show: () => {}, inset: 0, offset: 0 }),
}));
vi.mock("../apps/native/src/lib/welcome-guide", () => ({
  launchedByLink: () => false,
  openedByNotification: () => false,
}));
vi.mock("../apps/native/src/lib/widget-calendar-api", () => ({}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: state.snapshot,
    userId: "self",
    online: true,
    editable: true,
    refresh: vi.fn(async () => true),
  }),
}));
// The home loads its icon with require(), which only Metro understands.
createRequire(import.meta.url).extensions[".png"] = (asset) => {
  asset.exports = "";
};
const { default: HomeRoute } = await vi.importActual<{
  default: () => ReactNode;
}>("../apps/native/src/app/index");

const addView = "＋ ビューを追加";
function open(input: {
  plan?: Plan;
  views?: number;
  notification?: Notification["kind"];
}) {
  const { plan, views = 3, notification } = input;
  state.values = [];
  state.snapshot = {
    ...(plan && { plan }),
    user: { id: "self", name: "自分" },
    workspace: { id: "workspace" },
    projects: [
      { id: "project-a", name: "A", color: "#000000" },
      { id: "project-b", name: "B", color: "#000000" },
    ],
    people: [],
    tasks: [],
    layoutVersion: 1,
    layout: {
      ...DEFAULT_LAYOUT,
      views: Array.from({ length: views }, (_, index) => ({
        ...DEFAULT_LAYOUT.views[0],
        id: `view-${index}`,
      })),
    },
    notifications: notification
      ? [
          {
            id: "notice",
            projectId: "project-b",
            taskId: null,
            messageId: null,
            kind: notification,
            title: "お知らせ",
            readAt: null,
            createdAt: "2026-12-26T00:00:00.000Z",
          },
        ]
      : [],
  } as unknown as Snapshot;
}
function render() {
  state.index = 0;
  state.buttons.clear();
  state.shown = { views: [], chat: null };
  return renderToStaticMarkup(createElement(HomeRoute));
}
beforeEach(() => {
  state.selected = null;
});

it.each([
  // Limits switched off, an older server or a cached snapshot: as before plans.
  { plan: undefined, below: 11, limit: 12 },
  { plan: "free", below: 3, limit: 4 },
  { plan: "plus", below: 11, limit: 12 },
] as const)(
  "offers another view below $limit views when the plan is $plan",
  ({ plan, below, limit }) => {
    open({ plan, views: below });
    render();
    expect(state.buttons.has(addView)).toBe(true);
    open({ plan, views: limit });
    render();
    expect(state.buttons.has(addView)).toBe(false);
  },
);

it("keeps every view of a layout that is already over the limit", () => {
  open({ plan: "free", views: 7 });
  render();
  expect(state.shown.views).toHaveLength(7);
  expect(state.buttons.has(addView)).toBe(false);
});

it("opens a retention notice on the project's tasks instead of its chat", async () => {
  open({ plan: "free", notification: "retention" });
  expect(render()).toContain("保存期間のお知らせ");
  state.buttons.get("開く")?.();
  await Promise.resolve();
  render();
  expect(state.selected).toBe("project-b");
  expect(state.shown.chat).toBeNull();
  expect(state.shown.views).toHaveLength(3);
});

it("still opens a mention in the project's chat, and leaves it for a retention notice", async () => {
  open({ notification: "mention" });
  render();
  state.buttons.get("開く")?.();
  await Promise.resolve();
  render();
  expect(state.shown.chat).toBe("project-b");
  const values = state.values;
  open({ notification: "retention" });
  state.values = values;
  render();
  state.buttons.get("開く")?.();
  await Promise.resolve();
  render();
  expect(state.shown.chat).toBeNull();
  expect(state.shown.views).toHaveLength(3);
});
