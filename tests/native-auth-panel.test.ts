import { createRequire } from "node:module";
import {
  type ComponentType,
  createElement,
  isValidElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://kotoseto.example.test";
const CONSENT =
  "登録すると、利用規約とプライバシーポリシーに同意したことになります。";
type Press = { text: string; onPress: () => void; role?: string };
const state = vi.hoisted(() => ({
  stateIndex: 0,
  mode: "login" as "login" | "register" | "reset" | "confirm",
  config: null as null | { googleReady: boolean; emailReady: boolean },
  presses: [] as Press[],
  openURL: vi.fn(async (_url: string) => true),
  social: vi.fn(async (_input: unknown) => ({ error: null })),
  fetch: vi.fn(async () => ({ data: { required: false } })),
  os: "ios",
  behaviors: [] as (string | undefined)[],
}));
// Server rendering needs a server snapshot; the first useState holds the
// /api/config result that an effect would otherwise load.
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
// Start the flow in the mode under test; the one-shot server render cannot
// press the mode buttons.
vi.mock("@taskroom/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@taskroom/shared")>();
  return {
    ...actual,
    AuthFlow: class extends actual.AuthFlow {
      constructor(...args: ConstructorParameters<typeof actual.AuthFlow>) {
        super(...args);
        this.state = {
          ...this.state,
          mode: state.mode,
          confirmation:
            state.mode === "confirm"
              ? {
                  required: true,
                  email: "te***@example.test",
                  delivered: true,
                  retryAfter: 0,
                }
              : null,
        };
      }
    },
  };
});
function textOf(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node))
    return textOf((node.props as { children?: ReactNode }).children);
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : "";
}
const host = ({ children }: { children?: ReactNode }) =>
  createElement("div", {}, children);
const pressable = (props: {
  children?: ReactNode;
  onPress?: () => void;
  accessibilityRole?: string;
}) => {
  if (props.onPress)
    state.presses.push({
      text: textOf(props.children),
      onPress: props.onPress,
      role: props.accessibilityRole,
    });
  return createElement("div", {}, props.children);
};
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  Linking: { openURL: state.openURL },
  Image: () => null,
  KeyboardAvoidingView: (props: {
    behavior?: string;
    children?: ReactNode;
  }) => {
    state.behaviors.push(props.behavior);
    return createElement("div", {}, props.children);
  },
  Pressable: pressable,
  ScrollView: host,
  Text: (props: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityRole?: string;
  }) => {
    if (props.onPress)
      state.presses.push({
        text: textOf(props.children),
        onPress: props.onPress,
        role: props.accessibilityRole,
      });
    return createElement("span", {}, props.children);
  },
  TextInput: () => null,
  View: host,
  StyleSheet: { create: <T>(styles: T) => styles },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("react-native-webview", () => ({ WebView: host }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://kotoseto.example.test",
  authClient: { signIn: { social: state.social }, $fetch: state.fetch },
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
  useWorkspace: () => ({ online: true, confirmSession: vi.fn() }),
}));

// The native panel requires its icon; resolve image assets to a stub id.
createRequire(import.meta.url).extensions[".png"] = (asset) => {
  Object.assign(asset, { exports: 1 });
};
async function render(
  mode: "login" | "register" | "reset" | "confirm" = "login",
  config = { googleReady: true, emailReady: true },
) {
  state.mode = mode;
  state.config = config;
  state.stateIndex = 0;
  state.presses = [];
  // The native app checks its platform-specific imports with its own tsconfig.
  const { AuthPanel } = await vi.importActual<{ AuthPanel: ComponentType }>(
    "../apps/native/src/components/AuthPanel",
  );
  return renderToStaticMarkup(createElement(AuthPanel));
}
const link = (text: string) => state.presses.find((p) => p.text === text);

beforeEach(() => {
  state.openURL.mockClear();
  state.social.mockClear();
  state.os = "ios";
});

describe("native login screen consent sentence", () => {
  it("shows the consent sentence with links that open in the device browser", async () => {
    const html = await render();
    expect(html.replace(/<[^>]*>/g, "")).toContain(CONSENT);
    const terms = link("利用規約");
    const privacy = link("プライバシーポリシー");
    expect(terms?.role).toBe("link");
    expect(privacy?.role).toBe("link");
    terms?.onPress();
    privacy?.onPress();
    expect(state.openURL).toHaveBeenNthCalledWith(1, `${ORIGIN}/terms`);
    expect(state.openURL).toHaveBeenNthCalledWith(2, `${ORIGIN}/privacy`);
  });
  it("does not crash the screen when the browser cannot be opened", async () => {
    await render();
    state.openURL.mockRejectedValueOnce(new Error("no browser"));
    link("利用規約")?.onPress();
    await vi.waitFor(() => expect(state.openURL).toHaveBeenCalledTimes(1));
    await Promise.resolve();
  });
  it.each(["login", "register", "reset"] as const)(
    "keeps the sentence in %s mode",
    async (mode) => {
      const html = await render(mode);
      expect(html).toContain("同意したことになります");
    },
  );
  it("keeps the sentence when only Google sign-in is ready", async () => {
    const html = await render("login", {
      googleReady: true,
      emailReady: false,
    });
    expect(html).toContain("同意したことになります");
  });
  it("leaves the sentence out of the code entry", async () => {
    const html = await render("confirm");
    expect(html).toContain("確認コード");
    expect(html).not.toContain("同意したことになります");
  });
});

// With edge-to-edge on, Android no longer resizes the window for the keyboard,
// and the root KeyboardAvoidingView is off while signed out.
describe("native login screen keyboard", () => {
  it.each(
    (["android", "ios"] as const).flatMap((os) =>
      (["login", "register", "reset", "confirm"] as const).map(
        (mode) => [os, mode] as const,
      ),
    ),
  )("lifts the form over the keyboard on %s in %s mode", async (os, mode) => {
    state.os = os;
    state.behaviors = [];
    await render(mode);
    expect(state.behaviors).toEqual(["padding"]);
  });
});

describe("native Google sign-in refusals", () => {
  it("sends Google refusals to the web login screen, which explains them", async () => {
    await render();
    link("G　Googleでログイン")?.onPress();
    await vi.waitFor(() => expect(state.social).toHaveBeenCalledTimes(1));
    expect(state.social).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/",
      errorCallbackURL: `${ORIGIN}/`,
    });
  });
});
