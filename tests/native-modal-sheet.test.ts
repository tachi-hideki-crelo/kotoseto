import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  os: "android",
  behaviors: [] as (string | undefined)[],
}));
vi.mock("react-native", () => {
  const host =
    (name: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement("div", { "data-host": name }, children);
  return {
    Platform: {
      get OS() {
        return state.os;
      },
    },
    KeyboardAvoidingView: ({
      behavior,
      children,
    }: {
      behavior?: string;
      children?: ReactNode;
    }) => {
      state.behaviors.push(behavior);
      return createElement("div", null, children);
    },
    Modal: host("Modal"),
    Pressable: host("Pressable"),
    Text: host("Text"),
    View: host("View"),
    StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {} },
    Keyboard: { addListener: () => ({ remove() {} }), isVisible: () => false },
    TextInput: { State: { currentlyFocusedInput: () => null } },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => object) => ({
    styles: create({}),
  }),
}));

const { ModalSheet } = await import("../apps/native/src/components/ModalSheet");

beforeEach(() => {
  state.behaviors = [];
});

// With edge-to-edge on, Android no longer shrinks a modal's window for the
// keyboard, so the sheet has to lift itself there as it does on iOS.
it.each(["android", "ios"])("lifts the sheet over the keyboard on %s", (os) => {
  state.os = os;
  renderToStaticMarkup(
    createElement(ModalSheet, {
      title: "通報する",
      visible: true,
      onClose() {},
      children: null,
    }),
  );
  expect(state.behaviors).toEqual(["padding"]);
});
