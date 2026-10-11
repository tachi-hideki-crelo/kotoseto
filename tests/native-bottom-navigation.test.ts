import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BottomNavigation } from "../apps/native/src/components/BottomNavigation";
import { HOME_MODES, type HomeMode } from "../apps/native/src/lib/home-link";
import { AppThemeProvider } from "../apps/native/src/lib/theme";

interface ButtonProps {
  children?: ReactNode;
  accessibilityLabel: string;
  accessibilityRole: string;
  accessibilityState: { selected?: boolean; disabled: boolean };
  disabled: boolean;
  onPress: () => void;
}
const { buttons, safeAreaEdges } = vi.hoisted(() => ({
  buttons: new Map<string, ButtonProps>(),
  safeAreaEdges: [] as string[][],
}));
vi.mock("react-native", () => ({
  Pressable: (props: ButtonProps) => {
    buttons.set(props.accessibilityLabel, props);
    return createElement(
      "button",
      {
        type: "button",
        role: props.accessibilityRole,
        "aria-label": props.accessibilityLabel,
        "aria-selected": props.accessibilityState.selected,
        disabled: props.disabled,
      },
      props.children,
    );
  },
  View: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  StyleSheet: { create: <T>(styles: T) => styles },
  useColorScheme: () => "light",
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({
    edges,
    children,
  }: {
    edges: string[];
    children?: ReactNode;
  }) => {
    safeAreaEdges.push(edges);
    return createElement("nav", {}, children);
  },
}));
const defaults = {
  mode: "page" as HomeMode,
  unread: 0,
  disabled: false,
  canAdd: true,
  onSelect: vi.fn(),
  onAdd: vi.fn(),
};
function render(
  patch: Partial<Parameters<typeof BottomNavigation>[0]> = {},
  theme: "light" | "dark" = "light",
) {
  return renderToStaticMarkup(
    createElement(
      AppThemeProvider,
      { mode: theme },
      createElement(BottomNavigation, { ...defaults, ...patch }),
    ),
  );
}
beforeEach(() => {
  buttons.clear();
  safeAreaEdges.length = 0;
  vi.clearAllMocks();
});

describe("native bottom navigation", () => {
  it.each(["light", "dark"] as const)(
    "shows four labelled sections and an icon-only central add action in %s theme",
    (theme) => {
      const html = render({}, theme);
      expect([...buttons.keys()]).toEqual([
        "ホーム",
        "チャット",
        "タスクを追加",
        "メモ",
        "過去のタスク",
      ]);
      expect(buttons.get("タスクを追加")?.accessibilityRole).toBe("button");
      // The action has an accessible label, but no visible text below the plus.
      const add = html.match(
        /<button[^>]*aria-label="タスクを追加"[^>]*>(.*?)<\/button>/,
      )?.[1];
      expect(add).toBeDefined();
      expect(add).not.toContain("<span");
      expect(html).not.toContain("タスクビュー");
      expect(safeAreaEdges).toEqual([["bottom"]]);
    },
  );
  it.each(HOME_MODES)(
    "selects the corresponding section for %s links",
    (mode) => {
      render({ mode });
      const expected =
        mode === "chat"
          ? "チャット"
          : mode === "notes"
            ? "メモ"
            : mode === "history"
              ? "過去のタスク"
              : "ホーム";
      const selected = [...buttons.values()].filter(
        (button) => button.accessibilityState.selected,
      );
      expect(selected.map((button) => button.accessibilityLabel)).toEqual([
        expected,
      ]);
      expect(selected[0]?.accessibilityRole).toBe("tab");
    },
  );
  it.each([
    ["ホーム", "page"],
    ["チャット", "chat"],
    ["メモ", "notes"],
    ["過去のタスク", "history"],
  ] as const)("opens %s without creating a task", (label, mode) => {
    render();
    buttons.get(label)?.onPress();
    expect(defaults.onSelect).toHaveBeenCalledExactlyOnceWith(mode);
    expect(defaults.onAdd).not.toHaveBeenCalled();
  });
  it.each(HOME_MODES)("offers task creation from %s", (mode) => {
    render({ mode });
    buttons.get("タスクを追加")?.onPress();
    expect(defaults.onAdd).toHaveBeenCalledOnce();
    expect(defaults.onSelect).not.toHaveBeenCalled();
  });
  it("announces the unread count and caps the visible badge without losing the count", () => {
    const html = render({ unread: 120 });
    expect(buttons.has("チャット、未読120件")).toBe(true);
    expect(html).toContain("99+");
    buttons.get("チャット、未読120件")?.onPress();
    expect(defaults.onSelect).toHaveBeenCalledExactlyOnceWith("chat");
  });
  it("removes the unread badge when all messages have been read", () => {
    const html = render({ mode: "chat", unread: 0 });
    expect(buttons.has("チャット")).toBe(true);
    expect(html).not.toContain("未読");
    expect(html).not.toContain("99+");
  });
  it("keeps browsing available when task creation is unavailable", () => {
    render({ canAdd: false });
    expect(buttons.get("タスクを追加")?.disabled).toBe(true);
    expect(buttons.get("タスクを追加")?.accessibilityState.disabled).toBe(true);
    for (const label of ["ホーム", "チャット", "メモ", "過去のタスク"])
      expect(buttons.get(label)?.disabled).toBe(false);
  });
  it("locks section switching and creation during an attachment upload", () => {
    render({ disabled: true });
    expect(buttons.size).toBe(5);
    for (const button of buttons.values()) {
      expect(button.disabled).toBe(true);
      expect(button.accessibilityState.disabled).toBe(true);
    }
  });
});
