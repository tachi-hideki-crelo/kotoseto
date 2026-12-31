import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Props = Record<string, unknown> & { children?: ReactNode };
type AlertButton = { text: string; onPress?: () => void };

const state = vi.hoisted(() => ({
  id: "task-1",
  editable: true,
  canGoBack: true,
  order: [] as string[],
  pressables: [] as Record<string, unknown>[],
  alert: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("expo-router", () => ({
  router: {
    back: () => state.order.push("back"),
    replace: (path: string) => state.order.push(`replace ${path}`),
    canGoBack: () => state.canGoBack,
  },
  useLocalSearchParams: () => ({ id: state.id, projectId: "project-1" }),
  usePreventRemove: () => () => state.order.push("release"),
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
    TextInput: () => null,
    View: box,
    useColorScheme: () => "light",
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
vi.mock("../apps/native/src/lib/api", () => ({
  api: { tasks: { delete: state.remove } },
  errorMessage: () => "失敗しました",
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: {
      projects: [{ id: "project-1", name: "企画" }],
      tasks: [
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
      ],
      people: [],
      messages: [],
      attachments: [],
    },
    userId: "user-1",
    editable: state.editable,
    online: state.editable,
    refresh: async () => {
      state.order.push("refresh");
      return true;
    },
  }),
}));

const { AppThemeProvider } = await import("../apps/native/src/lib/theme");
const { default: TaskEditorRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/task/[id]");

function deleteButton() {
  state.pressables.length = 0;
  renderToStaticMarkup(
    createElement(
      AppThemeProvider,
      { mode: "light" },
      createElement(TaskEditorRoute),
    ),
  );
  return state.pressables.find((props) => props.testID === "task-delete") as
    | { disabled: boolean; onPress: () => void }
    | undefined;
}
// The buttons of the confirmation opened by the nth press.
const confirmation = (index = 0) =>
  state.alert.mock.calls[index]?.[2] as AlertButton[];
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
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
    confirmation()
      .find((item) => item.text === "削除する")
      ?.onPress?.();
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
    confirmation()
      .find((item) => item.text === "削除する")
      ?.onPress?.();
    await settled();
    expect(state.order).toEqual(["delete", "release", "replace /", "refresh"]);
  });

  it("deletes and closes once when confirmed twice", async () => {
    const button = deleteButton();
    button?.onPress();
    button?.onPress();
    for (const index of [0, 1])
      confirmation(index)
        .find((item) => item.text === "削除する")
        ?.onPress?.();
    await settled();
    expect(state.remove).toHaveBeenCalledTimes(1);
    expect(state.order.filter((step) => step === "back")).toHaveLength(1);
  });

  it("stays open on a failure, and retries as the same operation", async () => {
    state.remove.mockRejectedValueOnce(new Error("offline"));
    const button = deleteButton();
    for (const index of [0, 1]) {
      button?.onPress();
      confirmation(index)
        .find((item) => item.text === "削除する")
        ?.onPress?.();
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
    expect(deleteButton()).toBeUndefined();
  });
});
