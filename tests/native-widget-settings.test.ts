import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

type Props = {
  children?: ReactNode;
  onPress?: () => void;
  onChangeText?: (text: string) => void;
  value?: string;
  accessibilityLabel?: string;
  accessibilityState?: { disabled?: boolean };
  disabled?: boolean;
  editable?: boolean;
};
const state = vi.hoisted(() => ({
  platform: { OS: "ios" },
  index: 0,
  refIndex: 0,
  values: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  effects: [] as Array<() => undefined | (() => void)>,
  buttons: new Map<string, Props>(),
  inputs: new Map<string, Props>(),
  user: "owner",
  online: true,
  signingOut: false,
  key: "owner" as string | null,
  read: vi.fn(),
  configure: vi.fn(async () => {}),
  time: "initial",
  setting: { enabled: false, inherited: false, version: 1 },
  readSetting: vi.fn(),
  saveSetting: vi.fn(),
  publish: vi.fn(async () => {}),
  refresh: vi.fn(async () => true),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => undefined | (() => void)) => {
    state.effects.push(effect);
  },
  useRef: <T>(initial: T) => {
    const index = state.refIndex++;
    state.refs[index] ??= { current: initial };
    return state.refs[index];
  },
  useState: <T>(initial: T) => {
    const index = state.index++;
    if (!(index in state.values)) state.values[index] = initial;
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
vi.mock("react-native", () => ({
  View: host,
  Text: host,
  ScrollView: host,
  TextInput: (props: Props) => {
    state.inputs.set(props.accessibilityLabel ?? "", props);
    return null;
  },
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  Platform: state.platform,
  StyleSheet: { create: <T>(styles: T) => styles },
  Pressable: (props: Props) => {
    state.buttons.set(
      props.accessibilityLabel ??
        renderToStaticMarkup(createElement(host, {}, props.children)).replace(
          /<[^>]*>/g,
          "",
        ),
      props,
    );
    return createElement(host, {}, props.children);
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => undefined,
  useRevealFocusedInput: () => {},
}));
vi.mock("expo-router", () => ({
  router: {},
  useLocalSearchParams: () => ({}),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "fake-operation" }));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    widgets: { read: state.read, configure: state.configure },
    notifications: {
      completionProject: state.readSetting,
      saveCompletionProject: state.saveSetting,
    },
  },
  errorMessage: String,
}));
vi.mock("../apps/native/src/lib/widgets.ios", () => ({
  publishUserWidgets: state.publish,
  requestAddWidget: async () => false,
}));
vi.mock("../apps/native/src/lib/widgets-data", () => ({
  widgetDisplayData: (value: unknown) => value,
  widgetPayload: (value: unknown) => value,
}));
vi.mock("../apps/native/src/components/WidgetPreview", () => ({
  WidgetPreview: ({ slot }: { slot: { days: unknown[] } }) =>
    createElement("span", {}, JSON.stringify(slot.days)),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    styles: create({}),
    colors: {},
  }),
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    userId: state.user,
    online: state.online,
    editable: state.online,
    authInvalid: false,
    data: {
      serverTime: state.time,
      projects: [{ id: "project-web", name: "制作" }],
    },
    refresh: state.refresh,
    isSigningOut: () => state.signingOut,
  }),
}));
const routePath = "../apps/native/src/app/widgets";
const { default: WidgetsRoute } = await import(routePath);
const completionPath =
  "../apps/native/src/components/CompletionNotificationSetting";
const { CompletionNotificationSetting } = await import(completionPath);
const slot = {
  slot: 1,
  kind: "calendar",
  projectId: null,
  assignee: "all",
  period: "all",
  priority: "all",
  title: "前のアカウントのカレンダー",
  tasks: [],
  days: [{ date: "2026-10-01", count: 731 }],
};
const data = { updatedAt: "2026-10-01T00:00:00Z", slots: [slot] };
function render() {
  state.index = state.refIndex = 0;
  state.effects = [];
  state.buttons.clear();
  state.inputs.clear();
  const element = WidgetsRoute();
  if (element.key !== state.key) {
    state.key = element.key;
    state.values = [];
    state.refs = [];
  }
  return renderToStaticMarkup(element);
}
beforeEach(() => {
  state.platform.OS = "ios";
  state.user = "owner";
  state.online = true;
  state.signingOut = false;
  state.key = "owner";
  state.values = [data, { 1: { ...slot } }, false, null];
  state.refs = [];
  state.read.mockReset().mockResolvedValue(data);
  state.configure.mockReset().mockResolvedValue(undefined);
  state.time = "initial";
  state.setting = { enabled: false, inherited: false, version: 1 };
  state.readSetting.mockReset().mockImplementation(async () => state.setting);
  state.saveSetting.mockReset();
  state.publish.mockReset().mockResolvedValue(undefined);
  state.refresh.mockReset().mockResolvedValue(true);
});

it("discards the previous account's widget state before rendering another account", () => {
  expect(render()).toContain("731");
  state.user = "another-user";
  const html = render();
  expect(state.key).toBe("another-user");
  expect(html).not.toContain("731");
  expect(html).not.toContain(slot.title);
});

it("preserves unsaved widget choices when reconnecting reloads saved settings", async () => {
  render();
  state.buttons.get("種類: カレンダー ›")?.onPress?.();
  state.online = false;
  render();
  state.online = true;
  render();
  state.effects[1]();
  await vi.waitFor(() => expect(state.read).toHaveBeenCalled());
  expect(render()).toContain("種類: プロジェクト");
});

it("does not discard edits made while an older widget save is still pending", async () => {
  let release = () => {};
  state.configure.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  render();
  state.buttons.get("種類: カレンダー ›")?.onPress?.();
  render();
  state.buttons.get("保存して反映")?.onPress?.();
  await vi.waitFor(() => expect(state.configure).toHaveBeenCalled());
  state.buttons.get("期間: すべて ›")?.onPress?.();
  release();
  await vi.waitFor(() => expect(state.values[2]).toBe(false));
  render();
  state.buttons.get("更新")?.onPress?.();
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledTimes(2));
  expect(render()).toContain("期間: 期限未設定");
});

it("ignores a background read that finishes after newer widget settings were saved", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.read.mockImplementationOnce(async () => {
    await waiting;
    return data;
  });
  // Reads after the save return what was saved; only the older one is stale.
  state.read.mockResolvedValue({
    ...data,
    slots: [{ ...slot, kind: "project" }],
  });
  render();
  state.buttons.get("更新")?.onPress?.();
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
  state.buttons.get("種類: カレンダー ›")?.onPress?.();
  render();
  state.buttons.get("保存して反映")?.onPress?.();
  await vi.waitFor(() => expect(state.values[2]).toBe(false));
  release();
  // Long enough for the older read to be handled.
  await new Promise((resolve) => setTimeout(resolve));
  expect(render()).toContain("種類: プロジェクト");
});

it("reloads a completion preference when a workspace update arrives during its save", async () => {
  state.values = [state.setting, false, null, null];
  const renderSetting = () => {
    state.index = state.refIndex = 0;
    state.effects = [];
    state.buttons.clear();
    return renderToStaticMarkup(
      createElement(CompletionNotificationSetting, {
        target: { projectId: "project-web" },
      }),
    );
  };
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.saveSetting.mockImplementationOnce(async () => {
    await waiting;
    state.setting = { enabled: true, inherited: false, version: 2 };
    return state.setting;
  });
  renderSetting();
  const cleanup = state.effects[1]();
  await vi.waitFor(() => expect(state.values[1]).toBe(false));
  renderSetting();
  state.buttons.get("タスクの完了を通知する")?.onPress?.();
  await vi.waitFor(() => expect(state.saveSetting).toHaveBeenCalled());
  if (typeof cleanup === "function") cleanup();
  state.time = "updated-while-saving";
  renderSetting();
  state.effects[1]();
  release();
  await vi.waitFor(() => expect(state.readSetting).toHaveBeenCalledTimes(2));
  expect(state.values[0]).toMatchObject({ enabled: true, version: 2 });
});

it("publishes saved widgets even when a manual refresh runs during configuration", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.configure.mockImplementationOnce(() => waiting);
  render();
  state.buttons.get("種類: カレンダー ›")?.onPress?.();
  render();
  state.buttons.get("保存して反映")?.onPress?.();
  await vi.waitFor(() => expect(state.configure).toHaveBeenCalled());
  state.buttons.get("更新")?.onPress?.();
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
  release();
  await vi.waitFor(() => expect(state.values[2]).toBe(false));
  expect(state.read).toHaveBeenCalledTimes(2);
  expect(state.publish).toHaveBeenCalledTimes(1);
});

it("does not put the widgets back when signing out starts during a save", async () => {
  let release = () => {};
  state.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(data);
      }),
  );
  render();
  state.buttons.get("保存して反映")?.onPress?.();
  await vi.waitFor(() => expect(state.read).toHaveBeenCalledOnce());
  state.signingOut = true;
  release();
  await vi.waitFor(() => expect(state.values[2]).toBe(false));
  expect(state.publish).not.toHaveBeenCalled();
});

it.each([false, true])(
  "uses the newer widget refresh when the older post-save read fails=%s",
  async (failOldRead) => {
    let release = () => {};
    state.read.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          release = () =>
            failOldRead
              ? reject(new Error("superseded read failed"))
              : resolve(data);
        }),
    );
    const latest = {
      ...data,
      updatedAt: "latest",
      slots: [{ ...slot, days: [{ date: "2026-10-01", count: 42 }] }],
    };
    state.read.mockResolvedValueOnce(latest);
    render();
    state.buttons.get("保存して反映")?.onPress?.();
    await vi.waitFor(() => expect(state.read).toHaveBeenCalledTimes(1));
    state.buttons.get("更新")?.onPress?.();
    await vi.waitFor(() => expect(state.values[0]).toBe(latest));
    release();
    await vi.waitFor(() => expect(state.values[2]).toBe(false));
    expect(state.values[0]).toBe(latest);
    expect(state.publish).toHaveBeenCalledExactlyOnceWith("owner", latest);
  },
);

it("retains a rejected completion save error through its deferred successful reload", async () => {
  state.values = [state.setting, false, null, null];
  const renderSetting = () => {
    state.index = state.refIndex = 0;
    state.effects = [];
    state.buttons.clear();
    return renderToStaticMarkup(
      createElement(CompletionNotificationSetting, {
        target: { projectId: "project-web" },
      }),
    );
  };
  renderSetting();
  const cleanup = state.effects[1]();
  await vi.waitFor(() => expect(state.values[1]).toBe(false));
  state.saveSetting.mockRejectedValueOnce(
    new Error("通知設定を保存できませんでした"),
  );
  state.refresh.mockImplementationOnce(async () => {
    if (typeof cleanup === "function") cleanup();
    state.time = "updated-after-rejection";
    renderSetting();
    state.effects[1]();
    return true;
  });
  renderSetting();
  state.buttons.get("タスクの完了を通知する")?.onPress?.();
  await vi.waitFor(() => expect(state.readSetting).toHaveBeenCalledTimes(3));
  expect(renderSetting()).toContain("通知設定を保存できませんでした");
  expect(state.values[0]).toMatchObject({ enabled: false, version: 1 });
});

it("offers a task order for list widgets but not for calendars, and no longer lists tasks on the settings screen", () => {
  const task = {
    id: "task-one",
    title: "設定画面には出さないタスク",
    projectId: "project-web",
    projectColor: "#000000",
    dueDate: null,
  };
  state.values = [
    { ...data, slots: [{ ...slot, kind: "project", tasks: [task] }] },
    { 1: { ...slot, kind: "project", sort: "due" } },
    false,
    null,
  ];
  const html = render();
  expect(html).toContain("並び順: 期限が近い順");
  expect(html).not.toContain("設定画面には出さないタスク");
  state.buttons.get("並び順: 期限が近い順 ›")?.onPress?.();
  expect(render()).toContain("並び順: 優先度が高い順");
  state.values = [data, { 1: { ...slot, sort: "due" } }, false, null];
  expect(render()).not.toContain("並び順");
});

it("lets each widget be named and sends the name with the saved settings", async () => {
  render();
  expect(state.inputs.get("表示枠1の名前")?.value).toBe("");
  state.inputs.get("表示枠1の名前")?.onChangeText?.("締切カレンダー");
  render();
  expect(state.inputs.get("表示枠1の名前")?.value).toBe("締切カレンダー");
  state.buttons.get("保存して反映")?.onPress?.();
  await vi.waitFor(() =>
    expect(state.configure).toHaveBeenCalledWith(
      expect.objectContaining({ slot: 1, name: "締切カレンダー" }),
    ),
  );
});

const lockedNotice = "この表示枠は、今のプランでは使えません";

it("keeps a locked slot's settings on screen but stops editing, saving and adding it", () => {
  state.platform.OS = "android";
  const saved = {
    ...slot,
    kind: "project",
    // Lost since: still a matter of the plan, not of choosing a project.
    projectId: "project-lost",
    sort: "due",
    name: "締切",
  };
  state.values = [
    {
      ...data,
      slots: [{ ...saved, title: "プラスで使えます", locked: true, tasks: [] }],
    },
    { 1: saved },
    false,
    null,
  ];
  const html = render();
  expect(html).toContain(lockedNotice);
  expect(html).toContain("プラスで使えます");
  expect(html).not.toContain("参加権限はありません");
  expect(html).not.toContain("プロジェクトを選択");
  expect(state.inputs.get("表示枠1の名前")).toMatchObject({
    value: "締切",
    editable: false,
    accessibilityState: { disabled: true },
  });
  for (const label of [
    "種類: プロジェクト ›",
    "担当: すべて ›",
    "期間: すべて ›",
    "優先度: すべて ›",
    "並び順: 期限が近い順 ›",
    "保存して反映",
    "保存してホーム画面に追加",
  ])
    expect(state.buttons.get(label)?.disabled, label).toBe(true);
  // Reading again and leaving still work.
  expect(state.buttons.get("更新")?.disabled).toBeFalsy();
  expect(state.buttons.get("‹ 戻る")?.disabled).toBeFalsy();
});

it.each([false, undefined])(
  "leaves a slot as it was when locked is %s",
  (locked) => {
    state.platform.OS = "android";
    state.values = [
      { ...data, slots: [{ ...slot, locked }] },
      { 1: { ...slot } },
      false,
      null,
    ];
    expect(render()).not.toContain(lockedNotice);
    expect(state.inputs.get("表示枠1の名前")?.editable).toBe(true);
    for (const label of [
      "種類: カレンダー ›",
      "保存して反映",
      "保存してホーム画面に追加",
    ])
      expect(state.buttons.get(label)?.disabled, label).toBe(false);
  },
);

it.each([true, undefined])(
  "hides the rows a locked slot has no true value for (locked: %s)",
  (locked) => {
    state.platform.OS = "android";
    const show = (saved: object) => {
      const value = { ...slot, name: null, addButton: false, ...saved };
      state.values = [
        { ...data, slots: [{ ...value, locked }] },
        { 1: value },
        false,
        null,
      ];
      return render();
    };
    // The server answers addButton false for a locked slot, whatever is saved.
    expect(show({ kind: "notes" }).includes("「メモを追加」ボタン")).toBe(
      !locked,
    );
    // A lost project has no name to show.
    expect(show({ projectId: "project-lost" }).includes("プロジェクト: ")).toBe(
      !locked,
    );
    expect(show({ projectId: "project-web" })).toContain("プロジェクト: 制作");
    expect(show({ projectId: null })).toContain("プロジェクト: すべて");
  },
);

it("refreshes the drafts of unedited slots after saving another one, and keeps unsaved edits", async () => {
  state.platform.OS = "android";
  const memo = {
    ...slot,
    kind: "notes",
    sort: "updated",
    name: "保存した名前",
    addButton: true,
    locked: false,
  };
  const edited = { ...memo, slot: 3 };
  // Locked when the screen opened, unlocked by the time slot 1 is saved.
  const unlocked = { ...memo, slot: 4 };
  const lockedMemo = { ...unlocked, locked: true, addButton: false };
  // Slot 1 comes last, so its save button is the one the harness keeps.
  state.values = [
    { ...data, slots: [edited, lockedMemo, slot] },
    { 1: { ...slot }, 3: { ...edited }, 4: { ...lockedMemo } },
    false,
    null,
  ];
  state.read.mockResolvedValue({
    ...data,
    slots: [
      { ...edited, name: "別の端末の名前", addButton: false },
      unlocked,
      slot,
    ],
  });
  render();
  state.inputs.get("表示枠3の名前")?.onChangeText?.("未保存の名前");
  render();
  state.buttons.get("保存して反映")?.onPress?.();
  await vi.waitFor(() => expect(state.publish).toHaveBeenCalled());
  expect(state.configure).toHaveBeenCalledWith(
    expect.objectContaining({ slot: 1 }),
  );
  const drafts = state.values[1] as Record<number, object>;
  expect(drafts[4]).toMatchObject({ slot: 4, addButton: true });
  expect(drafts[3]).toMatchObject({ name: "未保存の名前", addButton: true });
});
