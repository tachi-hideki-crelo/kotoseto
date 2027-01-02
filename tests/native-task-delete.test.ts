import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Props = Record<string, unknown> & { children?: ReactNode };
type AlertButton = { text: string; onPress?: () => void };

const state = vi.hoisted(() => ({
  // Hook slots, indexed by call order; render() replays them like React does.
  slots: [] as unknown[],
  slotIndex: 0,
  tasks: [] as object[],
  holding: false,
  leave: (_event: { repeat: () => void }) => {},
  refresh: async () => {},
  id: "task-1",
  editable: true,
  canGoBack: true,
  order: [] as string[],
  pressables: [] as Record<string, unknown>[],
  inputs: [] as Record<string, unknown>[],
  alert: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: <T>(initial: T) => {
    const index = state.slotIndex++;
    if (!(index in state.slots)) state.slots[index] = initial;
    return [
      state.slots[index] as T,
      (next: T | ((current: T) => T)) => {
        state.slots[index] =
          typeof next === "function"
            ? (next as (current: T) => T)(state.slots[index] as T)
            : next;
      },
    ];
  },
  useRef: <T>(initial: T) => {
    const index = state.slotIndex++;
    if (!(index in state.slots)) state.slots[index] = { current: initial };
    return state.slots[index] as { current: T };
  },
}));
vi.mock("expo-router", () => ({
  router: {
    back: () => state.order.push("back"),
    replace: (path: string) => state.order.push(`replace ${path}`),
    canGoBack: () => state.canGoBack,
  },
  useLocalSearchParams: () => ({ id: state.id, projectId: "project-1" }),
  usePreventRemove: (holding: boolean, leave: typeof state.leave) => {
    state.holding = holding;
    state.leave = leave;
    return () => state.order.push("release");
  },
}));
vi.mock("expo-crypto", () => {
  let next = 0;
  return { randomUUID: () => `operation-${++next}` };
});
vi.mock("react-native", () => {
  const box = ({ children }: Props) => createElement("div", {}, children);
  return {
    ActivityIndicator: box,
    Alert: { alert: state.alert },
    Platform: { OS: "ios" },
    Pressable: (props: Props) => {
      state.pressables.push(props);
      return createElement("div", {}, props.children);
    },
    ScrollView: box,
    StyleSheet: { create: <T>(styles: T) => styles },
    Text: box,
    TextInput: (props: Props) => {
      state.inputs.push(props);
      return null;
    },
    View: box,
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: Props) => createElement("div", {}, children),
}));
for (const name of [
  "AttachmentField",
  "CompletionNotificationSetting",
  "DateField",
  "RecurrenceFields",
  "TaskCategoryField",
  "TaskDraftList",
  "TimeField",
])
  vi.doMock(`../apps/native/src/components/${name}`, () => ({
    [name]: () => null,
  }));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => [],
  useRevealFocusedInput: () => null,
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { tasks: { delete: state.remove } },
  errorMessage: () => "失敗しました",
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: {
      projects: [{ id: "project-1", name: "企画" }],
      tasks: state.tasks,
      people: [],
      messages: [],
      attachments: [],
    },
    userId: "user-1",
    editable: state.editable,
    online: state.editable,
    refresh: async () => {
      state.order.push("refresh");
      await state.refresh();
      return true;
    },
  }),
}));

const { default: TaskEditorRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/task/[id]");

function render() {
  state.slotIndex = 0;
  state.pressables.length = 0;
  state.inputs.length = 0;
  return renderToStaticMarkup(createElement(TaskEditorRoute)).replace(
    /<[^>]*>/g,
    " ",
  );
}
function deleteButton() {
  render();
  return state.pressables.find((props) => props.testID === "task-delete") as
    | { disabled: boolean; onPress: () => void }
    | undefined;
}
const confirm = (index = 0) =>
  confirmation(index)
    .find((item) => item.text === "削除する")
    ?.onPress?.();
// The buttons of the confirmation opened by the nth press.
const confirmation = (index = 0) =>
  state.alert.mock.calls[index]?.[2] as AlertButton[];
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  state.slots.length = 0;
  state.tasks = [
    {
      id: "task-1",
      projectId: "project-1",
      title: "企画書",
      description: "",
      status: "todo",
      priority: "none",
      assigneeId: null,
      dueDate: null,
      dueAt: null,
      version: 3,
    },
  ];
  state.refresh = async () => {};
  state.id = "task-1";
  state.editable = true;
  state.canGoBack = true;
  state.order.length = 0;
  state.alert.mockReset();
  state.remove.mockReset().mockImplementation(async () => {
    state.order.push("delete");
  });
});

describe("deleting a task from the phone's editor", () => {
  it("asks first, and deletes nothing when cancelled", async () => {
    deleteButton()?.onPress();
    expect(state.alert).toHaveBeenCalledWith(
      "タスクを削除",
      expect.stringContaining("企画書"),
      expect.any(Array),
    );
    const cancel = confirmation().find((item) => item.text === "キャンセル");
    expect(cancel).toBeDefined();
    cancel?.onPress?.();
    await settled();
    expect(state.remove).not.toHaveBeenCalled();
  });

  it("deletes the version shown, then closes before refreshing", async () => {
    deleteButton()?.onPress();
    confirm();
    await settled();
    expect(state.remove).toHaveBeenCalledExactlyOnceWith({
      id: "task-1",
      version: 3,
      operationId: expect.any(String),
    });
    expect(state.order).toEqual(["delete", "release", "back", "refresh"]);
  });

  it("goes home when there is no screen to go back to", async () => {
    state.canGoBack = false;
    deleteButton()?.onPress();
    confirm();
    await settled();
    expect(state.order).toEqual(["delete", "release", "replace /", "refresh"]);
  });

  it("deletes and closes once when confirmed twice", async () => {
    const button = deleteButton();
    button?.onPress();
    button?.onPress();
    for (const index of [0, 1]) confirm(index);
    await settled();
    expect(state.remove).toHaveBeenCalledTimes(1);
    expect(state.order.filter((step) => step === "back")).toHaveLength(1);
  });

  it("stays open on a failure, and retries as the same operation", async () => {
    state.remove.mockRejectedValueOnce(new Error("offline"));
    const button = deleteButton();
    for (const index of [0, 1]) {
      button?.onPress();
      confirm(index);
      await settled();
      if (index === 0) expect(state.order).toEqual(["refresh"]);
    }
    const [first, second] = state.remove.mock.calls;
    expect(second).toEqual(first);
    expect(state.order).toEqual([
      "refresh",
      "delete",
      "release",
      "back",
      "refresh",
    ]);
  });

  it("is off while read-only, and absent for a new task", () => {
    state.editable = false;
    const button = deleteButton();
    expect(button?.disabled).toBe(true);
    button?.onPress();
    expect(state.alert).not.toHaveBeenCalled();
    state.editable = true;
    state.id = "new";
    state.slots.length = 0;
    expect(deleteButton()).toBeUndefined();
  });

  it("keeps the task after a conflict, and asks for the latest first", async () => {
    state.remove.mockRejectedValueOnce({ code: "CONFLICT" });
    deleteButton()?.onPress();
    confirm();
    await settled();
    expect(deleteButton()?.disabled).toBe(true);
    const shown = render();
    expect(shown).toContain("削除していません");
    expect(shown).toContain("最新の内容を読み込む");
    expect(state.order).toEqual(["refresh"]);
    // Leaving the list later is not taken for a finished delete.
    state.tasks = [];
    expect(render()).not.toContain("削除が済んだ");
  });

  it("holds the screen while deleting, and says so", async () => {
    let finish = () => {};
    state.remove.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    deleteButton()?.onPress();
    confirm();
    expect(render()).toContain("削除中…");
    expect(state.holding).toBe(true);
    state.leave({ repeat: vi.fn() });
    expect(state.alert).toHaveBeenLastCalledWith(
      "削除中です",
      expect.any(String),
    );
    // A sync drops the task before the answer arrives.
    state.tasks = [];
    expect(render()).toContain("タスクを削除しています");
    finish();
    await settled();
    expect(state.order).toEqual(["release", "back", "refresh"]);
  });

  it("lets go of a task that is gone when only the answer was lost", async () => {
    render();
    const title = state.inputs[0] as { onChangeText: (text: string) => void };
    title.onChangeText("企画書2");
    render();
    expect(state.holding).toBe(true);
    state.remove.mockRejectedValueOnce(new Error("offline"));
    state.refresh = async () => {
      state.tasks = [];
    };
    deleteButton()?.onPress();
    confirm();
    await settled();
    expect(render()).toContain("タスクが見つかりません");
    // The edits went with the task: leaving asks nothing.
    expect(state.holding).toBe(false);
    (state.pressables[0] as { onPress: () => void }).onPress();
    expect(state.order).toEqual(["refresh", "release", "back"]);
  });

  it("starts no second delete while a failed one is still refreshing", async () => {
    let finish = () => {};
    state.refresh = () => new Promise<void>((resolve) => (finish = resolve));
    state.remove.mockRejectedValueOnce(new Error("offline"));
    const button = deleteButton();
    button?.onPress();
    button?.onPress();
    confirm(0);
    await settled();
    confirm(1);
    await settled();
    expect(state.remove).toHaveBeenCalledTimes(1);
    finish();
    await settled();
    expect(deleteButton()?.disabled).toBe(false);
  });

  it("deletes nothing when the connection dropped before the answer", async () => {
    deleteButton()?.onPress();
    state.editable = false;
    render();
    confirm();
    await settled();
    expect(state.remove).not.toHaveBeenCalled();
  });
});
