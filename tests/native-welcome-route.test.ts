import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  screenOptions: [] as Record<string, unknown>[],
}));
vi.mock("expo-router", () => ({
  router: { back: vi.fn(), replace: vi.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
  Stack: {
    Screen: ({ options }: { options?: Record<string, unknown> }) => {
      if (options) state.screenOptions.push(options);
      return null;
    },
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: ({ children }: { children?: ReactNode }) =>
    createElement("button", { type: "button" }, children),
  View: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  StyleSheet: { create: <T>(styles: T) => styles },
  useColorScheme: () => "light",
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { guide: { dismiss: vi.fn(async () => {}) } },
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: { projects: [] },
    userId: "user-1",
    refresh: vi.fn(async () => {}),
  }),
}));

const { AppThemeProvider } = await import("../apps/native/src/lib/theme");
// Load the real route with its native host boundaries mocked. Its source is
// type-checked separately by the app's platform-aware TypeScript config.
const { default: WelcomeRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/welcome");

beforeEach(() => {
  state.screenOptions.length = 0;
});

// iOS 26 lets a right swipe anywhere on a stack screen go back. On the guide
// that swipe is meant to page back a card, and going back closes the guide for
// good, so the screen keeps only the edge swipe.
describe("WelcomeRoute", () => {
  it("turns off the full-screen back swipe so a right swipe pages back", () => {
    renderToStaticMarkup(
      createElement(
        AppThemeProvider,
        { mode: "light" },
        createElement(WelcomeRoute),
      ),
    );
    expect(state.screenOptions).toContainEqual(
      expect.objectContaining({ fullScreenGestureEnabled: false }),
    );
  });
});
