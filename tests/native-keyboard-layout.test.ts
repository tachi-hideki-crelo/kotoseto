import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

interface KeyboardFrame {
  children: ReactNode;
  behavior?: string;
  enabled: boolean;
  keyboardVerticalOffset?: number;
}
const state = vi.hoisted(() => ({
  os: "ios",
  userId: "test-user" as string | null,
  authInvalid: false,
  showChrome: true,
  frames: [] as KeyboardFrame[],
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  useColorScheme: () => "light",
  KeyboardAvoidingView: (props: KeyboardFrame) => {
    state.frames.push(props);
    return createElement(
      "div",
      { "data-keyboard-frame": true },
      props.children,
    );
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  WorkspaceProvider: ({ children }: { children: ReactNode }) => children,
  useWorkspace: () => ({
    userId: state.userId,
    authInvalid: state.authInvalid,
    data: { layout: { theme: "light" } },
  }),
}));
vi.mock("../apps/native/src/lib/columns-context", () => ({
  ColumnProvider: ({ children }: { children: ReactNode }) => children,
  useColumns: () => ({
    wide: false,
    columns: 1,
    preference: 2,
    setPreference: () => {},
    viewColumns: {},
    columnsForView: () => 1,
    setViewColumns: () => {},
  }),
}));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("expo-router", () => ({
  Stack: () =>
    createElement(
      "main",
      { id: "routes" },
      state.showChrome
        ? [
            createElement("header", { key: "header", style: { height: 280 } }),
            createElement("footer", { key: "nav", style: { height: 64 } }),
          ]
        : null,
    ),
}));
vi.mock("../apps/native/src/components/AppUpdateNotice", () => ({
  AppUpdateNotice: () => createElement("aside", { id: "app-update" }),
}));
// The native app checks these platform-specific imports with its own tsconfig.
const { default: RootLayout } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/_layout");
beforeEach(() => {
  state.frames.length = 0;
  state.showChrome = true;
});

interface NativeAvoider {
  props: KeyboardFrame;
  state: { bottom: number };
  _keyboardEvent: {
    duration: number;
    endCoordinates: { screenY: number; height: number };
  } | null;
  _onLayout: (event: unknown) => Promise<void>;
  _updateBottomIfNecessary: () => Promise<void>;
  componentDidUpdate: (props: KeyboardFrame, state: { bottom: number }) => void;
}
function installedAvoider(os = "ios") {
  // Exercise the installed RN lifecycle, not a copied keyboard-padding formula.
  const source = readFileSync(
    "node_modules/react-native/Libraries/Components/Keyboard/KeyboardAvoidingView.js",
    "utf8",
  );
  const code = transformSync(source, {
    babelrc: false,
    configFile: false,
    filename: "KeyboardAvoidingView.js",
    plugins: [
      "@babel/plugin-transform-flow-strip-types",
      "@babel/plugin-transform-react-jsx",
      "@babel/plugin-transform-modules-commonjs",
    ],
  })?.code;
  if (!code)
    throw new Error("Could not transform installed KeyboardAvoidingView");
  const dependencies: Record<string, unknown> = {
    react: {
      Component: class {
        props: KeyboardFrame;
        state = { bottom: 0 };
        constructor(props: KeyboardFrame) {
          this.props = props;
        }
        setState(patch: Partial<{ bottom: number }>) {
          this.state = { ...this.state, ...patch };
        }
      },
      createRef: () => ({ current: null }),
    },
    "../../LayoutAnimation/LayoutAnimation": { configureNext() {} },
    "../../StyleSheet/StyleSheet": {
      compose: (a: unknown, b: unknown) => [a, b],
    },
    "../../Utilities/Platform": { OS: os },
    "../AccessibilityInfo/AccessibilityInfo": {
      prefersCrossFadeTransitions: async () => false,
    },
    "../View/View": "View",
    "./Keyboard": {
      isVisible: () => false,
      addListener: () => ({ remove() {} }),
    },
  };
  const module = {
    exports: {} as { default?: new (props: KeyboardFrame) => NativeAvoider },
  };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (id: string) => {
      if (!Object.hasOwn(dependencies, id))
        throw new Error(`Unexpected native dependency: ${id}`);
      return dependencies[id];
    },
  });
  if (!module.exports.default) throw new Error("Missing native avoider");
  return module.exports.default;
}

it.each(["before", "after"])(
  "keeps native iOS padding correct when chrome changes %s the keyboard event",
  async (order) => {
    Object.assign(state, {
      os: "ios",
      userId: "test-user",
      authInvalid: false,
    });
    renderToStaticMarkup(createElement(RootLayout));
    const Native = installedAvoider();
    const frame = state.frames.at(-1);
    if (!frame) throw new Error("Missing root keyboard frame");
    const avoider = new Native(frame);
    const layout = () => ({
      persist() {},
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } },
    });
    await avoider._onLayout(layout());
    const updateChrome = async () => {
      const previousProps = avoider.props,
        previousState = { ...avoider.state };
      // Changes inside navigation leave the outer avoidance frame at screen origin.
      state.showChrome = false;
      renderToStaticMarkup(createElement(RootLayout));
      avoider.props = state.frames.at(-1) as KeyboardFrame;
      await avoider._onLayout(layout());
      avoider.componentDidUpdate(previousProps, previousState);
    };
    if (order === "before") await updateChrome();
    avoider._keyboardEvent = {
      duration: 0,
      endCoordinates: { screenY: 524, height: 320 },
    };
    await avoider._updateBottomIfNecessary();
    if (order === "after") await updateChrome();
    expect(avoider.state.bottom).toBe(320);
    expect(844 - avoider.state.bottom).toBe(524);
    avoider._keyboardEvent = null;
    await avoider._updateBottomIfNecessary();
    expect(avoider.state.bottom).toBe(0);
  },
);

it.each([
  ["ios", "test-user", false, true],
  ["ios", null, false, false],
  ["ios", "test-user", true, false],
  ["android", "test-user", false, true],
  ["android", null, false, false],
  ["android", "test-user", true, false],
] as const)(
  "uses root avoidance only for authenticated native sessions (%s, %s, invalid=%s)",
  (os, userId, authInvalid, enabled) => {
    Object.assign(state, { os, userId, authInvalid });
    const html = renderToStaticMarkup(createElement(RootLayout));
    const frame = state.frames.at(-1);
    expect(state.frames).toHaveLength(1);
    expect(frame?.enabled).toBe(enabled);
    expect(frame?.behavior).toBe("padding");
    expect(frame?.keyboardVerticalOffset ?? 0).toBe(0);
    // Banner changes and hiding Home's header must not move the avoidance frame.
    // AuthPanel owns its keyboard layout, so anonymous/invalid sessions use it alone.
    expect(html).toContain(
      '<div data-keyboard-frame="true"><aside id="app-update"></aside><main id="routes">',
    );
  },
);

it.each(["overlay", "resize-before-event", "resize-after-event"])(
  "keeps the Android viewport above the IME without double compensation (%s)",
  async (mode) => {
    Object.assign(state, {
      os: "android",
      userId: "test-user",
      authInvalid: false,
    });
    renderToStaticMarkup(createElement(RootLayout));
    const frame = state.frames.at(-1);
    if (!frame) throw new Error("Missing native keyboard frame");
    const Native = installedAvoider("android");
    const avoider = new Native(frame);
    let height = 844;
    const layout = async (nextHeight: number) => {
      height = nextHeight;
      await avoider._onLayout({
        persist() {},
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height } },
      });
    };
    await layout(844);
    if (mode === "resize-before-event") await layout(524);
    avoider._keyboardEvent = {
      duration: 0,
      endCoordinates: { screenY: 524, height: 320 },
    };
    await avoider._updateBottomIfNecessary();
    if (mode === "resize-after-event") await layout(524);
    expect(height - avoider.state.bottom).toBe(524);
    // Emoji/input-language panels can change IME height while it stays open.
    avoider._keyboardEvent.endCoordinates = { screenY: 444, height: 400 };
    await avoider._updateBottomIfNecessary();
    if (mode !== "overlay") await layout(444);
    expect(height - avoider.state.bottom).toBe(444);
    avoider._keyboardEvent = null;
    await avoider._updateBottomIfNecessary();
    await layout(844);
    expect(avoider.state.bottom).toBe(0);
  },
);

import { readFileSync } from "node:fs";
import vm from "node:vm";
import { transformSync } from "@babel/core";
