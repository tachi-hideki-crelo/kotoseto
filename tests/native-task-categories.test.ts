import { type TaskCategory, taskDraftFieldsSchema } from "@taskroom/shared";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hooks, runEffects } from "./helpers/react-slots";

type Props = Record<string, unknown> & { children?: ReactNode };
type Field = {
  projectId: string;
  picked: string[];
  disabled: boolean;
  onPick: (picked: string[]) => void;
  onAdding: (adding: boolean) => void;
};

const state = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  data: {} as Record<string, unknown>,
  holding: false,
  field: null as unknown,
  // keyboardShouldPersistTaps of each ScrollView, the outermost first.
  taps: [] as unknown[],
  buttons: new Map<string, { onPress: () => void }>(),
  inputs: new Map<string, (text: string) => void>(),
  create: vi.fn(),
  update: vi.fn(),
  saveDraft: vi.fn(),
  getDraft: vi.fn(),
  getTask: vi.fn(),
  listRecurring: vi.fn(),
  updateRecurring: vi.fn(),
}));
vi.mock("react", async (original) => {
  const { slotReact } = await import("./helpers/react-slots");
  return slotReact(await original<typeof import("react")>());
});
vi.mock("expo-router", () => ({
  router: { back: vi.fn(), replace: vi.fn(), canGoBack: () => true },
  useLocalSearchParams: () => state.params,
  usePreventRemove: (holding: boolean) => {
    state.holding = holding;
    return () => {};
  },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "operation" }));
vi.mock("react-native", () => {
  const box = ({ children }: Props) => createElement("div", {}, children);
  return {
    ActivityIndicator: () => null,
    Alert: { alert: vi.fn() },
    Platform: { OS: "android" },
    Pressable: (props: Props) => {
      const text = renderToStaticMarkup(
        createElement(box, {}, props.children),
      ).replace(/<[^>]*>/g, "");
      state.buttons.set(
        (props.accessibilityLabel as string | undefined) ?? text,
        props as unknown as { onPress: () => void },
      );
      return createElement("div", {}, props.children);
    },
    ScrollView: (props: Props) => {
      state.taps.push(props.keyboardShouldPersistTaps);
      return box(props);
    },
    StyleSheet: { create: <T>(styles: T) => styles },
    Text: box,
    TextInput: (props: Props) => {
      state.inputs.set(
        props.placeholder as string,
        props.onChangeText as (text: string) => void,
      );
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
  "ConfirmActionSheet",
  "DateField",
  "RecurrenceFields",
  "TaskDraftList",
  "TimeField",
])
  vi.doMock(`../apps/native/src/components/${name}`, () => ({
    [name]: () => null,
  }));
vi.mock("../apps/native/src/components/ModalSheet", () => ({
  ModalSheet: ({ children }: Props) => createElement("div", {}, children),
}));
vi.mock("../apps/native/src/components/TaskCategoryField", () => ({
  TaskCategoryField: (props: object) => {
    state.field = props;
    return null;
  },
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => [],
  useRevealFocusedInput: () => null,
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: () => ({ colors: {}, styles: {} }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    tasks: { create: state.create, update: state.update, get: state.getTask },
    drafts: { get: state.getDraft, save: state.saveDraft },
    recurringTasks: {
      list: state.listRecurring,
      update: state.updateRecurring,
    },
  },
  errorMessage: () => "失敗しました",
  isUnauthorized: () => false,
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: state.data,
    userId: "user-1",
    sessionPending: false,
    loading: false,
    editable: true,
    online: true,
    refresh: async () => true,
  }),
}));

const load = async (path: string) =>
  (await vi.importActual<{ default: ComponentType }>(path)).default;
const TaskEditor = await load("../apps/native/src/app/task/[id]");
const RecurringTasks = await load("../apps/native/src/app/recurring-tasks");

let screen = TaskEditor;
// Until nothing changes any more, as React renders.
async function render() {
  let html = "";
  for (let round = 0; round < 10; round++) {
    hooks.index = 0;
    hooks.dirty = false;
    state.buttons.clear();
    state.taps.length = 0;
    html = renderToStaticMarkup(createElement(screen));
    runEffects();
    await new Promise((resolve) => setTimeout(resolve));
    if (!hooks.dirty) break;
  }
  return html;
}
const field = () => state.field as Field;
async function pick(ids: string[]) {
  field().onPick(ids);
  await render();
}
async function press(label: string) {
  const button = state.buttons.get(label);
  if (!button) throw new Error(`No button ${label}`);
  button.onPress();
  await render();
}
const sent = (mock: { mock: { lastCall?: unknown[] } }) =>
  mock.mock.lastCall?.[0] as Record<string, unknown> & {
    fields: Record<string, unknown>;
  };

const category = (
  id: string,
  name: string,
  projectId: string,
): TaskCategory => ({
  id,
  projectId,
  name,
  emoji: "🎨",
  color: "#62866b",
  position: 0,
  version: 1,
});
const task = {
  id: "task-1",
  projectId: "home",
  title: "壁紙を選ぶ",
  description: "",
  status: "todo",
  priority: "none",
  assigneeId: null,
  dueDate: null,
  dueAt: null,
  startDate: null,
  startAt: null,
  version: 3,
  categoryIds: ["design", "shop"],
};

beforeEach(() => {
  hooks.reset();
  screen = TaskEditor;
  state.params = { id: "new", projectId: "home" };
  state.data = {
    projects: [
      { id: "home", name: "家" },
      { id: "work", name: "仕事" },
    ],
    people: [],
    messages: [],
    attachments: [],
    tasks: [task],
    categories: [
      category("design", "デザイン", "home"),
      category("shop", "買い物", "home"),
      category("work-design", "デザイン", "work"),
    ],
  };
  for (const mock of [state.create, state.update, state.updateRecurring])
    mock.mockReset().mockResolvedValue({ id: "task-1", version: 4 });
  state.saveDraft.mockReset().mockImplementation(async (input: object) => ({
    ...input,
    id: "draft-1",
    version: 1,
  }));
});

describe("a task's categories on the phone", () => {
  it("are saved with a new task, and count as input to lose", async () => {
    await render();
    expect(field()).toMatchObject({ projectId: "home", picked: [] });
    expect(state.holding).toBe(false);
    await pick(["shop"]);
    expect(state.holding).toBe(true);
    await pick([]);
    expect(state.holding).toBe(false);
    await pick(["shop"]);
    state.inputs.get("やることを入力")?.("掃除");
    await render();
    await press("保存する");
    expect(sent(state.create)).toMatchObject({
      title: "掃除",
      projectId: "home",
      categoryIds: ["shop"],
    });
  });

  it("follow the project by name, and come back with it", async () => {
    await render();
    state.inputs.get("やることを入力")?.("掃除");
    await pick(["design", "shop"]);
    await press("仕事を選択");
    expect(field()).toMatchObject({
      projectId: "work",
      picked: ["design", "shop"],
    });
    await press("下書きに保存して閉じる");
    expect(sent(state.saveDraft)).toMatchObject({
      projectId: "work",
      fields: { categoryIds: ["work-design"] },
    });
    await press("家を選択");
    await press("保存する");
    expect(sent(state.create).categoryIds).toEqual(["design", "shop"]);
  });

  it("are those of the draft opened", async () => {
    state.params = { id: "new", draftId: "draft-1" };
    state.getDraft.mockResolvedValue({
      id: "draft-1",
      projectId: "home",
      version: 1,
      fields: taskDraftFieldsSchema.parse({
        title: "掃除",
        categoryIds: ["shop"],
      }),
    });
    await render();
    expect(field().picked).toEqual(["shop"]);
    expect(state.holding).toBe(false);
    await pick([]);
    expect(state.holding).toBe(true);
  });

  it("are changed, taken out and moved with an existing task", async () => {
    state.params = { id: "task-1" };
    await render();
    expect(field().picked).toEqual(["design", "shop"]);
    expect(state.holding).toBe(false);
    await pick([]);
    expect(state.holding).toBe(true);
    await press("保存する");
    expect(sent(state.update).categoryIds).toEqual([]);
    hooks.reset();
    await render();
    await press("仕事に移動");
    expect(field().projectId).toBe("work");
    await press("保存する");
    expect(sent(state.update)).toMatchObject({
      projectId: "work",
      categoryIds: ["work-design"],
    });
  });

  it("are made in a sheet whose buttons work while the keyboard is up", async () => {
    await render();
    expect(state.taps).toEqual(["never"]);
    field().onAdding(true);
    await render();
    expect(state.taps).toEqual(["handled"]);
  });

  it("are left as saved while the list of them is unknown", async () => {
    state.params = { id: "task-1" };
    delete state.data.categories;
    await render();
    await press("保存する");
    expect(sent(state.update)).toMatchObject({ id: "task-1", version: 3 });
    expect(sent(state.update).categoryIds).toBeUndefined();
  });

  it("are changed for what a recurring task adds from now on", async () => {
    screen = RecurringTasks;
    state.listRecurring.mockResolvedValue({
      tasks: [
        {
          id: "series-1",
          projectId: "home",
          template: { ...task, title: "水やり", attachmentIds: [] },
          rule: { unit: "week", interval: 1, advanceDays: 1 },
          active: false,
          canRun: true,
          nextOccurrence: 1,
          version: 2,
        },
      ],
      nextCursor: null,
    });
    state.data.projects = [{ id: "home", name: "家" }];
    await render();
    await press("編集");
    expect(field()).toMatchObject({
      projectId: "home",
      picked: ["design", "shop"],
    });
    // Its sheet is inside the list's ScrollView.
    expect(state.taps).toEqual(["handled", "handled"]);
    await pick(["shop"]);
    await press("保存する");
    expect(sent(state.updateRecurring)).toMatchObject({
      id: "series-1",
      version: 2,
      categoryIds: ["shop"],
    });
  });
});
