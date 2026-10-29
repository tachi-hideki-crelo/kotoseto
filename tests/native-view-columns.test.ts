import type { Snapshot } from "@taskroom/shared";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppThemeProvider } from "../apps/native/src/lib/theme";

const state = vi.hoisted(() => ({
  buttons: new Map<string, () => void>(),
  wide: false,
  viewColumns: {} as Record<string, 1 | 2>,
  setViewColumns: vi.fn(),
  alert: vi.fn(),
  save: vi.fn(async () => ({})),
}));
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return `${node}`;
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node)
    return textOf((node.props as { children?: ReactNode }).children);
  return "";
}
vi.mock("expo-router", () => ({
  router: { back: vi.fn(), canGoBack: () => true, replace: vi.fn() },
  useLocalSearchParams: () => ({ id: "view-a" }),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Alert: { alert: state.alert },
  Pressable: (props: { children?: ReactNode; onPress: () => void }) => {
    state.buttons.set(textOf(props.children).replace(/^✓ /, ""), props.onPress);
    return createElement("button", { type: "button" }, props.children);
  },
  ScrollView: ({ children }: { children?: ReactNode }) =>
    createElement("main", {}, children),
  View: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  TextInput: () => createElement("input"),
  StyleSheet: { create: <T>(styles: T) => styles },
  useColorScheme: () => "light",
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => undefined,
  useRevealFocusedInput: () => {},
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { layout: { save: state.save } },
  errorMessage: (cause: unknown) => String(cause),
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: {
      user: { id: "self" },
      projects: [],
      people: [],
      workspace: { id: "workspace" },
      layoutVersion: 1,
      layout: {
        views: [
          {
            id: "view-a",
            title: "ビューA",
            type: "list",
            width: 1,
            projectId: null,
            status: "all",
            assignee: "all",
            priority: "all",
            sort: "due",
            period: "all",
          },
          {
            id: "view-b",
            title: "ビューB",
            type: "list",
            width: 1,
            projectId: null,
            status: "all",
            assignee: "all",
            priority: "all",
            sort: "due",
            period: "all",
          },
        ],
      },
    } as unknown as Snapshot,
    editable: true,
    online: true,
    authInvalid: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../apps/native/src/lib/columns-context", () => ({
  useColumns: () => ({
    wide: state.wide,
    viewColumns: state.viewColumns,
    setViewColumns: state.setViewColumns,
  }),
}));
const { default: ViewEditorRoute } = await vi.importActual<{
  default: () => ReactNode;
}>("../apps/native/src/app/view/[id]");
function render() {
  return renderToStaticMarkup(
    createElement(
      AppThemeProvider,
      { mode: "light" },
      createElement(ViewEditorRoute),
    ),
  );
}
beforeEach(() => {
  state.buttons.clear();
  state.wide = false;
  state.viewColumns = {};
  state.setViewColumns.mockClear();
  state.alert.mockClear();
  state.save.mockClear();
});

describe("per-view width in the view editor", () => {
  it("hides the width choice on ordinary phones", () => {
    expect(render()).not.toContain("広い画面での幅");
  });
  it("saves the chosen width for this view on this device right away", () => {
    state.wide = true;
    expect(render()).toContain("広い画面での幅");
    state.buttons.get("全幅（1カラム）")?.();
    expect(state.setViewColumns).toHaveBeenLastCalledWith("view-a", 1);
    state.buttons.get("半幅（2カラム）")?.();
    expect(state.setViewColumns).toHaveBeenLastCalledWith("view-a", 2);
    state.buttons.get("全体の設定に従う")?.();
    expect(state.setViewColumns).toHaveBeenLastCalledWith("view-a", null);
  });
  it("still lists every width option when a view has an override", () => {
    state.wide = true;
    state.viewColumns = { "view-a": 2 };
    expect(render()).toContain("半幅（2カラム）");
    expect(render()).toContain("全体の設定に従う");
  });
  it("drops the stored width once the view is deleted", async () => {
    render();
    state.buttons.get("ビューを削除")?.();
    const buttons = state.alert.mock.calls[0]?.[2] as {
      text: string;
      onPress?: () => void;
    }[];
    buttons.find((button) => button.text === "削除")?.onPress?.();
    await vi.waitFor(() =>
      expect(state.setViewColumns).toHaveBeenCalledExactlyOnceWith(
        "view-a",
        null,
      ),
    );
    expect(state.save).toHaveBeenCalledOnce();
  });
  it("keeps the stored width when deleting the view fails", async () => {
    state.save.mockRejectedValueOnce(new Error("offline"));
    render();
    state.buttons.get("ビューを削除")?.();
    const buttons = state.alert.mock.calls[0]?.[2] as {
      text: string;
      onPress?: () => void;
    }[];
    buttons.find((button) => button.text === "削除")?.onPress?.();
    await vi.waitFor(() => expect(state.save).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(state.setViewColumns).not.toHaveBeenCalled();
  });
});
