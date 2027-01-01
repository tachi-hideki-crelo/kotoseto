import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hooks } from "./helpers/react-slots";

interface ButtonProps {
  accessibilityLabel?: string;
  accessibilityState?: { selected?: boolean };
  children?: ReactNode;
  disabled?: boolean;
  onPress: () => void;
}
const screen = vi.hoisted(() => ({
  buttons: new Map<string, ButtonProps>(),
  search: (_text: string) => {},
  recent: [] as string[],
  remember: vi.fn(),
}));
vi.mock("react", async (original) => {
  const { slotReact } = await import("./helpers/react-slots");
  return slotReact(await original<typeof import("react")>());
});
type HostProps = { children?: ReactNode };
function host({ children }: HostProps) {
  return createElement("div", {}, children);
}
vi.mock("react-native", () => ({
  View: host,
  ScrollView: host,
  Text: host,
  StyleSheet: { create: <T>(styles: T) => styles },
  TextInput: (props: { onChangeText: (text: string) => void }) => {
    screen.search = props.onChangeText;
    return null;
  },
  Pressable: (props: ButtonProps) => {
    const text = renderToStaticMarkup(
      createElement(host, {}, props.children),
    ).replace(/<[^>]*>/g, "");
    screen.buttons.set(props.accessibilityLabel ?? text, props);
    return createElement("button", { type: "button" }, props.children);
  },
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: () => ({ colors: {}, styles: {} }),
}));
vi.mock("../apps/native/src/lib/recent-emojis", () => ({
  recentEmojis: () => screen.recent,
  rememberEmoji: screen.remember,
}));
const { EmojiPicker } = await vi.importActual<{
  EmojiPicker: ComponentType<Record<string, unknown>>;
}>("../apps/native/src/components/EmojiPicker");

const choose = vi.fn();
function render(props: Record<string, unknown> = {}) {
  hooks.index = 0;
  screen.buttons.clear();
  return renderToStaticMarkup(
    createElement(EmojiPicker, {
      userId: "u1",
      value: null,
      allowNone: true,
      disabled: false,
      onChoose: choose,
      ...props,
    }),
  );
}
const has = (label: string) => screen.buttons.has(label);
const press = (label: string) => screen.buttons.get(label)?.onPress();

describe("the phone's emoji picker", () => {
  beforeEach(() => {
    hooks.reset();
    choose.mockReset();
    screen.remember.mockReset();
    screen.recent = [];
  });

  it("switches groups and keeps the way to have no emoji in each", () => {
    expect(render()).not.toContain("最近使ったもの");
    expect(has("絵文字 🎨")).toBe(true);
    press("食べ物");
    render();
    expect(has("絵文字 🍙")).toBe(true);
    expect(has("絵文字 🎨")).toBe(false);
    press("絵文字なし");
    expect(choose).toHaveBeenCalledExactlyOnceWith(null);
    render({ allowNone: false });
    expect(has("絵文字なし")).toBe(false);
  });

  it("finds by words across groups, picks and remembers", () => {
    render();
    screen.search("カイモノ");
    expect(render()).toContain("件");
    press("絵文字 🛒");
    expect(choose).toHaveBeenCalledExactlyOnceWith("🛒");
    expect(screen.remember).toHaveBeenCalledExactlyOnceWith("u1", "🛒");
    screen.search("ぞぞぞ");
    expect(render()).toContain("見つかりませんでした");
    // The groups stay, and one of them ends the search.
    const starter = screen.buttons.get("よく使う");
    expect(starter?.accessibilityState?.selected).toBe(false);
    press("食べ物");
    render();
    expect(has("絵文字 🍙")).toBe(true);
    press("よく使う");
    render();
    expect(has("絵文字 🎨")).toBe(true);
  });

  it("shows the recent ones first, marks the chosen one, and can be disabled", () => {
    screen.recent = ["🛒"];
    expect(render({ value: "🛒", disabled: true })).toContain("最近使ったもの");
    expect(has("絵文字なし")).toBe(true);
    const chosen = screen.buttons.get("絵文字 🛒");
    expect(chosen?.accessibilityState?.selected).toBe(true);
    expect(chosen?.disabled).toBe(true);
    expect(screen.buttons.get("食べ物")?.disabled).toBe(true);
  });
});
