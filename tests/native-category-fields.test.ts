import type { Snapshot, TaskCategory } from "@taskroom/shared";
import {
  type ComponentType,
  createElement,
  type ReactNode,
  useState,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hooks } from "./helpers/react-slots";

type Props = Record<string, unknown> & { children?: ReactNode };
type Button = {
  accessibilityState?: { checked?: boolean; disabled?: boolean };
  disabled?: boolean;
  onPress: () => void;
};
type AlertButton = { text: string; onPress?: () => void };
type Call = (input: Record<string, unknown>) => Promise<unknown>;

const screen = vi.hoisted(() => ({
  buttons: new Map<string, unknown>(),
  type: (_text: string) => {},
  // The sheets shown, by title, with what closes each.
  sheets: new Map<string, () => void>(),
  pickEmoji: (_emoji: string) => {},
  data: {} as Record<string, unknown>,
  editable: true,
  refresh: vi.fn(async () => true),
  alert: vi.fn(),
  dismiss: vi.fn(),
  api: {
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    reorder: vi.fn(),
    copy: vi.fn(),
  },
}));
vi.mock("react", async (original) => {
  const { slotReact } = await import("./helpers/react-slots");
  return slotReact(await original<typeof import("react")>());
});
vi.mock("expo-crypto", () => {
  let next = 0;
  return { randomUUID: () => `operation-${++next}` };
});
vi.mock("react-native", () => {
  const box = ({ children }: Props) => createElement("div", {}, children);
  return {
    ActivityIndicator: () => "処理中",
    Alert: { alert: screen.alert },
    Keyboard: { dismiss: screen.dismiss },
    Pressable: (props: Props) => {
      const text = renderToStaticMarkup(
        createElement(box, {}, props.children),
      ).replace(/<[^>]*>/g, "");
      screen.buttons.set(
        (props.accessibilityLabel as string | undefined) ?? text,
        props,
      );
      return createElement("button", { type: "button" }, props.children);
    },
    ScrollView: box,
    StyleSheet: { create: <T>(styles: T) => styles },
    Text: box,
    TextInput: (props: { onChangeText: (text: string) => void }) => {
      screen.type = props.onChangeText;
      return null;
    },
    View: box,
  };
});
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: () => ({ colors: {}, styles: {} }),
}));
vi.mock("../apps/native/src/components/ModalSheet", () => ({
  ModalSheet: (props: Props) => {
    if (!props.visible) return null;
    screen.sheets.set(props.title as string, props.onClose as () => void);
    return createElement("section", {}, props.children);
  },
}));
vi.mock("../apps/native/src/components/EmojiPicker", () => ({
  EmojiPicker: (props: { onChoose: (emoji: string) => void }) => {
    screen.pickEmoji = props.onChoose;
    return null;
  },
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { categories: screen.api },
  errorMessage: (cause: unknown) => (cause as Error).message,
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: screen.data,
    userId: "user-1",
    editable: screen.editable,
    refresh: screen.refresh,
    rememberCategory: (saved: TaskCategory) => {
      const list = screen.data.categories as TaskCategory[];
      screen.data.categories = [
        ...list.filter(({ id }) => id !== saved.id),
        saved,
      ];
    },
  }),
}));

const load = (name: string) =>
  vi.importActual<Record<string, ComponentType<Record<string, unknown>>>>(
    `../apps/native/src/components/${name}`,
  );
const { TaskCategoryField } = await load("TaskCategoryField");
const { CategorySettings } = await load("CategorySettings");
const { TaskLabels } = await load("TaskLabels");
// The screen around one holds what its sheet is open for.
const FieldOnScreen = (props: Props) => {
  const [adding, onAdding] = useState(false);
  return createElement(TaskCategoryField, { ...props, adding, onAdding });
};
const SettingsOnScreen = (props: Props) => {
  const [editing, onEditing] = useState<unknown>(null);
  return createElement(CategorySettings, { ...props, editing, onEditing });
};

const category = (
  id: string,
  name: string,
  emoji: string,
  projectId = "home",
  position = 0,
): TaskCategory => ({
  id,
  projectId,
  name,
  emoji,
  color: "#62866b",
  position,
  version: 1,
});
const home = { id: "home", name: "家", emoji: "🏠" };
const work = { id: "work", name: "仕事", emoji: null };
const design = category("design", "デザイン", "🎨", "home", 0);
const shop = category("shop", "買い物", "🛒", "home", 1);
const call = category("call", "連絡", "📞", "home", 2);
const repair = category("repair", "修理", "🔧", "home", 3);
const workDesign = category("work-design", "デザイン", "🖌️", "work");

let component: ComponentType<Record<string, unknown>>;
let props: Record<string, unknown>;
function render() {
  hooks.index = 0;
  screen.buttons.clear();
  screen.sheets.clear();
  return renderToStaticMarkup(createElement(component, props)).replace(
    /<[^>]*>/g,
    " ",
  );
}
const button = (label: string) =>
  screen.buttons.get(label) as Button | undefined;
function press(label: string) {
  const found = button(label);
  if (!found || found.disabled) throw new Error(`${label} cannot be pressed`);
  found.onPress();
  return render();
}
const settled = async () => {
  await new Promise((resolve) => setTimeout(resolve));
  return render();
};
const answer = (text: string) =>
  (screen.alert.mock.lastCall?.[2] as AlertButton[] | undefined)
    ?.find((item) => item.text === text)
    ?.onPress?.();

beforeEach(() => {
  hooks.reset();
  screen.editable = true;
  screen.refresh.mockReset().mockResolvedValue(true);
  screen.alert.mockReset();
  for (const mock of Object.values(screen.api)) mock.mockReset();
  screen.data = {
    projects: [home, work],
    categories: [design, shop, call, repair, workDesign],
  } satisfies Partial<Record<keyof Snapshot, unknown>>;
});

describe("the categories on a task's row", () => {
  const show = (categoryIds?: string[]) => {
    component = TaskLabels;
    props = { task: { categoryIds }, project: home, color: "#000000" };
    return render();
  };
  it("names a single one and shows only the emojis of several", () => {
    expect(show(["design"])).toMatch(/🎨\s+デザイン/);
    const several = show(["shop", "design"]);
    expect(several).toContain("🎨 🛒");
    expect(several).not.toContain("デザイン");
  });
  it("shows the project alone without categories, or with deleted ones only", () => {
    for (const ids of [undefined, [], ["gone"]])
      expect(show(ids).trim()).toBe("🏠 家");
  });
});

describe("choosing a task's categories", () => {
  let picked: string[];
  beforeEach(() => {
    picked = [];
    component = FieldOnScreen;
    props = {
      projectId: "home",
      disabled: false,
      get picked() {
        return picked;
      },
      onPick: (next: string[]) => {
        picked = next;
      },
    };
  });

  it("offers the project's own, up to three at a time", () => {
    render();
    expect([...screen.buttons.keys()]).toEqual([
      "デザイン",
      "買い物",
      "連絡",
      "修理",
      "カテゴリを新しく作る",
    ]);
    press("デザイン");
    press("買い物");
    expect(press("連絡")).toContain("つまで付けられます");
    expect(picked).toEqual(["design", "shop", "call"]);
    expect(button("修理")?.disabled).toBe(true);
    press("買い物");
    expect(picked).toEqual(["design", "call"]);
    expect(button("修理")?.disabled).toBe(false);
    expect(button("デザイン")?.accessibilityState?.checked).toBe(true);
  });

  it("follows the project by name and says what it lacks", () => {
    picked = ["design", "shop"];
    props.projectId = "work";
    expect(render()).toContain("「買い物」は、選んだプロジェクトに無いため");
    expect(button("デザイン")?.accessibilityState?.checked).toBe(true);
  });

  it("makes one and gives it to the task", async () => {
    screen.api.create.mockResolvedValue({ id: "new" });
    render();
    press("カテゴリを新しく作る");
    press("作って付ける");
    expect(render()).toContain("カテゴリの名前を入力してください");
    expect(screen.api.create).not.toHaveBeenCalled();
    screen.type("  掃除 ");
    render();
    press(
      [...screen.buttons.keys()].find((key) => key.includes("絵文字を選択")) ??
        "",
    );
    expect(screen.sheets.has("カテゴリの絵文字")).toBe(true);
    screen.pickEmoji("🛒");
    expect(render()).toContain("で使用中です");
    press("作って付ける");
    await settled();
    expect(screen.api.create).toHaveBeenCalledExactlyOnceWith({
      name: "掃除",
      emoji: "🛒",
      color: expect.any(String),
      projectId: "home",
      operationId: expect.any(String),
    });
    expect(picked).toEqual(["new"]);
    expect(screen.sheets.size).toBe(0);
    expect(button("掃除")?.accessibilityState?.checked).toBe(true);
  });

  it("only makes it when the task has three already", async () => {
    picked = ["design", "shop", "call"];
    screen.api.create.mockResolvedValue({ id: "new" });
    render();
    press("カテゴリを新しく作る");
    screen.type("掃除");
    render();
    press("作る");
    await settled();
    expect(picked).toEqual(["design", "shop", "call"]);
  });

  it("keeps what was typed after a refusal, and retries as the same operation", async () => {
    screen.api.create.mockRejectedValue(new Error("通信できません"));
    render();
    press("カテゴリを新しく作る");
    screen.type("掃除");
    render();
    for (const _ of [0, 1]) {
      press("作って付ける");
      expect(await settled()).toContain("通信できません");
    }
    const [first, second] = screen.api.create.mock.calls;
    expect(second).toEqual(first);
    expect(screen.refresh).toHaveBeenCalled();
    expect(picked).toEqual([]);
  });

  it("asks before a typed name is lost, and not without one", () => {
    render();
    press("カテゴリを新しく作る");
    screen.sheets.get("新しいカテゴリ")?.();
    expect(screen.alert).not.toHaveBeenCalled();
    render();
    expect(screen.sheets.size).toBe(0);
    hooks.reset();
    render();
    press("カテゴリを新しく作る");
    screen.type("掃除");
    render();
    screen.sheets.get("新しいカテゴリ")?.();
    render();
    expect(screen.sheets.size).toBe(1);
    answer("保存せずに閉じる");
    render();
    expect(screen.sheets.size).toBe(0);
  });

  it("stays open while it saves", async () => {
    let finish = (_: { id: string }) => {};
    screen.api.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render();
    press("カテゴリを新しく作る");
    screen.type("掃除");
    render();
    const save = button("作って付ける");
    save?.onPress();
    save?.onPress();
    render();
    screen.sheets.get("新しいカテゴリ")?.();
    render();
    expect(screen.sheets.size).toBe(1);
    expect(screen.alert).not.toHaveBeenCalled();
    finish({ id: "new" });
    await settled();
    expect(screen.sheets.size).toBe(0);
    expect(screen.api.create).toHaveBeenCalledTimes(1);
  });
});

describe("managing a project's categories", () => {
  beforeEach(() => {
    component = SettingsOnScreen;
    props = { project: home, canDelete: true, disabled: false };
  });
  const calls = (mock: { mock: { calls: unknown[][] } }) =>
    mock.mock.calls.map(([input]) => input as Record<string, unknown>);

  it("saves a change with the version it was opened with", async () => {
    screen.api.update.mockResolvedValue({ version: 2 });
    render();
    press("買い物を編集");
    screen.type("買いもの");
    render();
    press("保存する");
    expect(await settled()).toContain("「買いもの」を保存しました");
    expect(calls(screen.api.update)).toEqual([
      expect.objectContaining({ id: "shop", name: "買いもの", version: 1 }),
    ]);
  });

  it("shows a change made elsewhere instead of overwriting it", async () => {
    render();
    press("買い物を編集");
    screen.type("買いもの");
    render();
    // Refused, which reads the list again.
    screen.api.update.mockRejectedValueOnce(new Error("競合しました"));
    screen.refresh.mockImplementation(async () => {
      screen.data.categories = [design, { ...shop, name: "食材", version: 5 }];
      return true;
    });
    press("保存する");
    expect(await settled()).toContain("食材」に変更されています");
    expect(button("保存する")?.disabled).toBe(true);
    // Nor is it deleted by a name it no longer has.
    expect(button("カテゴリを削除")?.disabled).toBe(true);
    press("最新の内容を読み込む");
    press("カテゴリを削除");
    expect(screen.alert.mock.lastCall?.[1]).toContain("「🛒 食材」を削除");
    expect(button("保存する")?.disabled).toBe(false);
    screen.api.update.mockResolvedValue({ version: 6 });
    press("保存する");
    await settled();
    expect(calls(screen.api.update).at(-1)).toMatchObject({
      name: "食材",
      version: 5,
    });
  });

  it("says when the one being changed was deleted elsewhere", () => {
    render();
    press("買い物を編集");
    screen.data.categories = [design];
    expect(render()).toContain("ほかの参加者が削除しました");
    expect(button("保存する")?.disabled).toBe(true);
    expect(button("カテゴリを削除")).toBeUndefined();
  });

  it("lets only the host delete, and asks first", async () => {
    props.canDelete = false;
    render();
    press("買い物を編集");
    expect(button("カテゴリを削除")).toBeUndefined();
    hooks.reset();
    props.canDelete = true;
    render();
    press("買い物を編集");
    press("カテゴリを削除");
    expect(screen.alert.mock.calls[0][1]).toContain("タスクは消えません");
    answer("キャンセル");
    await settled();
    expect(screen.api.delete).not.toHaveBeenCalled();
    screen.api.delete.mockResolvedValue({ ok: true });
    answer("削除する");
    expect(render()).not.toContain("ほかの参加者が");
    expect(await settled()).toContain("「買い物」を削除しました");
    expect(calls(screen.api.delete)).toEqual([
      { id: "shop", operationId: expect.any(String) },
    ]);
  });

  it("saves the last order when pressed on while one is being saved", async () => {
    const release: (() => void)[] = [];
    const held: Call = () =>
      new Promise((resolve) => release.push(() => resolve({ ok: true })));
    screen.api.reorder.mockImplementation(held);
    render();
    expect(button("デザインを上へ移動")?.disabled).toBe(true);
    press("デザインを下へ移動");
    press("デザインを下へ移動");
    press("デザインを下へ移動");
    expect(button("デザインを下へ移動")?.disabled).toBe(true);
    release[0]();
    await settled();
    release[1]();
    expect(await settled()).toContain("「デザイン」を4番目に移動しました");
    expect(calls(screen.api.reorder).map(({ ids }) => ids)).toEqual([
      ["shop", "design", "call", "repair"],
      ["shop", "call", "repair", "design"],
    ]);
  });

  it("keeps a saved order that could not be read again, until it can be", async () => {
    screen.data.serverTime = "1";
    screen.api.reorder.mockResolvedValue({ ok: true });
    screen.refresh.mockResolvedValue(false);
    render();
    press("デザインを下へ移動");
    await settled();
    expect(button("買い物を上へ移動")?.disabled).toBe(true);
    // The next move starts from it.
    press("デザインを下へ移動");
    await settled();
    expect(calls(screen.api.reorder).at(-1)?.ids).toEqual([
      "shop",
      "call",
      "design",
      "repair",
    ]);
    // Read at last: what the project has counts, whatever its order.
    screen.data.serverTime = "2";
    render();
    render();
    expect(button("デザインを上へ移動")?.disabled).toBe(true);
  });

  it("says so when a copy or a deletion cannot be seen in the list yet", async () => {
    const hint = "次に読み込めたときに反映されます";
    screen.refresh.mockResolvedValue(false);
    screen.api.copy.mockResolvedValue({ copied: 1 });
    render();
    press("ほかのプロジェクトからコピー");
    press("仕事からコピー");
    expect(await settled()).toContain(`コピーしました。一覧には、${hint}`);
    screen.api.delete.mockResolvedValue({ ok: true });
    press("買い物を編集");
    press("カテゴリを削除");
    answer("削除する");
    expect(await settled()).toContain(`削除しました。一覧には、${hint}`);
    screen.refresh.mockResolvedValue(true);
    press("ほかのプロジェクトからコピー");
    press("仕事からコピー");
    expect(await settled()).not.toContain(hint);
  });

  it("goes back to the saved order after a refusal", async () => {
    screen.api.reorder.mockRejectedValue(new Error("更新できません"));
    render();
    press("修理を上へ移動");
    expect(await settled()).toContain("更新できません");
    expect(button("修理を下へ移動")?.disabled).toBe(true);
  });

  it("copies from a project that has some", async () => {
    screen.api.copy.mockResolvedValue({ copied: 1 });
    render();
    press("ほかのプロジェクトからコピー");
    expect(screen.dismiss).toHaveBeenCalled();
    // Nothing left to copy for a moment: no empty sheet.
    const { categories } = screen.data;
    screen.data.categories = [design];
    render();
    // React would render again by itself after a change made while rendering.
    render();
    expect(screen.sheets.size).toBe(0);
    screen.data.categories = categories;
    render();
    expect(screen.sheets.size).toBe(0);
    press("ほかのプロジェクトからコピー");
    press("仕事からコピー");
    expect(await settled()).toContain(
      "「仕事」から1個のカテゴリをコピーしました",
    );
    expect(calls(screen.api.copy)).toEqual([
      {
        fromProjectId: "work",
        projectId: "home",
        operationId: expect.any(String),
      },
    ]);
    hooks.reset();
    screen.data.categories = [design];
    render();
    expect(button("ほかのプロジェクトからコピー")).toBeUndefined();
  });

  it("offers no more at thirty, and nothing while read-only", () => {
    props.disabled = true;
    render();
    for (const label of [
      "＋ カテゴリを作る",
      "ほかのプロジェクトからコピー",
      "デザインを編集",
      "デザインを下へ移動",
    ])
      expect(button(label)?.disabled).toBe(true);
    props.disabled = false;
    screen.data.categories = Array.from({ length: 30 }, (_, index) =>
      category(`c${index}`, `名前${index}`, "🎨", "home", index),
    );
    expect(render()).toContain("30個までです");
    expect(button("＋ カテゴリを作る")).toBeUndefined();
  });
});
