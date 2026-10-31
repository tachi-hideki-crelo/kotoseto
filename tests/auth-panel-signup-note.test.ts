import { createRequire } from "node:module";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const NOTE = "はじめての方は「新規登録」から登録できます。";
const state = vi.hoisted(() => ({
  stateIndex: 0,
  config: null as null | {
    googleReady: boolean;
    emailReady: boolean;
  },
}));
// Server rendering needs a server snapshot; the native panel's first useState
// holds the /api/config result that an effect would otherwise load.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      snapshot: () => T,
    ) => actual.useSyncExternalStore(subscribe, snapshot, snapshot),
    useState: <T>(initial: T | (() => T)) => {
      const index = state.stateIndex++;
      return actual.useState(
        index === 0 && state.config ? (state.config as T) : initial,
      );
    },
  };
});
const host = ({ children }: { children?: ReactNode }) =>
  createElement("div", {}, children);
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Image: () => null,
  KeyboardAvoidingView: host,
  Pressable: host,
  ScrollView: host,
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  TextInput: () => null,
  View: host,
  StyleSheet: { create: <T>(styles: T) => styles },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("react-native-webview", () => ({ WebView: host }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://kotoseto.example.test",
  authClient: {},
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => [],
  useRevealFocusedInput: () => undefined,
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: () => ({ styles: new Proxy({}, { get: () => ({}) }) }),
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({ online: true }),
}));
vi.mock("../apps/web/src/lib/cache", () => ({ clearCache: vi.fn() }));

// The native panel requires its icon; resolve image assets to a stub id.
createRequire(import.meta.url).extensions[".png"] = (asset) => {
  Object.assign(asset, { exports: 1 });
};
beforeEach(() => {
  state.stateIndex = 0;
  state.config = null;
  vi.stubGlobal("location", new URL("https://kotoseto.example.test/"));
});

describe("sign-up note on the login screen", () => {
  it.each([
    [true, true],
    [false, false],
  ])(
    "web shows the note only when email sign-up is available (emailReady=%s)",
    async (emailReady, shown) => {
      const { AuthPanel } = await import(
        "../apps/web/src/components/AuthPanel"
      );
      const html = renderToStaticMarkup(
        createElement(AuthPanel, {
          googleReady: true,
          emailReady,
          refresh: async () => undefined,
        }),
      );
      expect(html.replace(NOTE, "").includes("新規登録")).toBe(shown);
      expect(html.includes(NOTE)).toBe(shown);
    },
  );
  it.each([
    [{ googleReady: true, emailReady: true }, true],
    [{ googleReady: true, emailReady: false }, false],
    [null, false],
  ])(
    "native shows the note only when email sign-up is available (%o)",
    async (config, shown) => {
      state.config = config;
      // The native app checks its platform-specific imports with its own tsconfig.
      const { AuthPanel } = await vi.importActual<{
        AuthPanel: ComponentType;
      }>("../apps/native/src/components/AuthPanel");
      const html = renderToStaticMarkup(createElement(AuthPanel));
      expect(html.replace(NOTE, "").includes("新規登録")).toBe(shown);
      expect(html.includes(NOTE)).toBe(shown);
    },
  );
});
