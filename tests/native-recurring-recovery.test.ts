import type { RecurringTask } from "@taskroom/shared";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

type Props = { children?: ReactNode; onPress?: () => void };
const state = vi.hoisted(() => ({
  index: 0,
  values: [] as unknown[],
  buttons: new Map<string, Props>(),
  list: vi.fn(),
  setActive: vi.fn(),
  refresh: vi.fn(async () => true),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {},
  useState: <T>(initial: T) => {
    const index = state.index++;
    if (!(index in state.values)) state.values[index] = initial;
    return [
      state.values[index],
      (next: T | ((current: T) => T)) => {
        state.values[index] =
          typeof next === "function"
            ? (next as (current: T) => T)(state.values[index] as T)
            : next;
      },
    ];
  },
}));
function host({ children }: Props) {
  return createElement("div", {}, children);
}
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: host,
  Text: host,
  ScrollView: host,
  ActivityIndicator: () => null,
  StyleSheet: { create: <T>(styles: T) => styles },
  Pressable: (props: Props) => {
    const label = renderToStaticMarkup(
      createElement(host, {}, props.children),
    ).replace(/<[^>]*>/g, "");
    state.buttons.set(label, props);
    return createElement(host, {}, props.children);
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("expo-router", () => ({ router: { back: vi.fn() } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "fake-operation" }));
vi.mock("../apps/native/src/components/ConfirmActionSheet", () => ({
  ConfirmActionSheet: () => null,
}));
vi.mock("../apps/native/src/components/TaskCategoryField", () => ({
  TaskCategoryField: () => null,
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: { projects: [{ id: "project-web", name: "制作", color: "blue" }] },
    userId: "demo-owner",
    editable: true,
    refresh: state.refresh,
  }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { recurringTasks: { list: state.list, setActive: state.setActive } },
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : "アクセスできません",
  isUnauthorized: (cause: { code?: string }) => cause?.code === "UNAUTHORIZED",
}));

import { InvitationNotice } from "../apps/native/src/components/InvitationNotice";

const routePath = "../apps/native/src/app/recurring-tasks";
const { default: RecurringTasksRoute } = await import(routePath);

const task: RecurringTask = {
  id: "series-one",
  projectId: "project-web",
  creatorId: "demo-owner",
  template: {
    title: "既存の定期タスク",
    description: "",
    status: "todo",
    priority: "medium",
    assigneeId: null,
    dueDate: "2026-10-20",
    dueAt: null,
    startDate: null,
    startAt: null,
    attachmentIds: [],
  },
  rule: { unit: "month", interval: 1, advanceDays: 1 },
  active: true,
  canRun: true,
  nextOccurrence: 1,
  nextAddDate: "2026-11-19",
  version: 1,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};
function render() {
  state.index = 0;
  state.buttons.clear();
  return renderToStaticMarkup(createElement(RecurringTasksRoute));
}
beforeEach(() => {
  state.values = ["", [task], "cursor-one", false, null, null, null, null, 0];
  state.list.mockReset();
  state.setActive.mockReset();
  state.refresh.mockClear();
});

it("reloads stale cards after a mutation conflict following a failed page request", async () => {
  state.list.mockRejectedValueOnce(new TypeError("ページを取得できません"));
  render();
  state.buttons.get("さらに表示")?.onPress?.();
  await vi.waitFor(() => expect(state.values[3]).toBe(false));
  state.setActive.mockRejectedValueOnce(new Error("別の端末で更新されました"));
  render();
  state.buttons.get("停止する")?.onPress?.();
  await vi.waitFor(() => expect(state.setActive).toHaveBeenCalled());
  await vi.waitFor(() => expect(state.values[4]).toBeNull());
  expect(render()).toContain("別の端末で更新されました");
  expect(state.buttons.has("再読み込み")).toBe(true);
  state.buttons.get("再読み込み")?.onPress?.();
  expect(state.values[8]).toBe(1);
  expect(state.list).toHaveBeenCalledTimes(1);
});

it("retains loaded cards and retries the failed page with the same cursor", async () => {
  state.list.mockRejectedValueOnce(new TypeError("通信を確認してください"));
  render();
  state.buttons.get("さらに表示")?.onPress?.();
  await vi.waitFor(() => expect(state.values[3]).toBe(false));
  expect(state.values[1]).toEqual([task]);
  const html = render();
  expect(html).toContain(task.template.title);
  expect(html).toContain("通信を確認してください");
  const second = {
    ...task,
    id: "series-two",
    template: { ...task.template, title: "次の定期タスク" },
  };
  state.list.mockResolvedValueOnce({ tasks: [second], nextCursor: null });
  state.buttons.get("続きを再試行")?.onPress?.();
  await vi.waitFor(() => expect(state.values[1]).toEqual([task, second]));
  expect(state.list).toHaveBeenNthCalledWith(
    2,
    { cursor: "cursor-one" },
    { signal: expect.any(AbortSignal) },
  );
  expect(render()).toContain(second.template.title);
});

it.each(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"])(
  "clears loaded private cards instead of retaining them after %s",
  async (code) => {
    state.list.mockRejectedValueOnce({ code });
    render();
    state.buttons.get("さらに表示")?.onPress?.();
    await vi.waitFor(() => expect(state.values[3]).toBe(false));
    expect(state.values[1]).toEqual([]);
    expect(state.values[2]).toBeNull();
    expect(state.refresh).toHaveBeenCalledWith(true);
    expect(render()).not.toContain(task.template.title);
  },
);

it.each([
  [3, null],
  [0, "読み取り失敗"],
])(
  "hides a disabled invitation notice with cached state %s",
  (count, error) => {
    state.values = [count, error, 0];
    state.index = 0;
    expect(
      renderToStaticMarkup(
        createElement(InvitationNotice, {
          userId: "demo-owner",
          serverTime: "2026-10-18T00:00:00Z",
          enabled: false,
        }),
      ),
    ).toBe("");
  },
);
