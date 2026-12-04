import { createRequire } from "node:module";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const NOTE = "はじめての方は「新規登録」から登録できます。";
const state = vi.hoisted(() => ({
  stateIndex: 0,
  snapshot: null as null | (() => { error?: string | null }),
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
    ) => {
      state.snapshot = snapshot as never;
      return actual.useSyncExternalStore(subscribe, snapshot, snapshot);
    },
    useState: <T>(initial: T | (() => T)) => {
      const index = state.stateIndex++;
      return actual.useState(
        index === 0 && state.config ? (state.config as T) : initial,
      );
    },
  };
});
const buttons = vi.hoisted(
  () => [] as { className?: string; onClick?: () => void }[],
);
vi.mock("../apps/web/src/components/common", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../apps/web/src/components/common")>();
  return {
    ...actual,
    Button: (props: { className?: string; onClick?: () => void }) => {
      buttons.push(props);
      return (actual.Button as (p: unknown) => ReactNode)(props);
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
vi.mock("../apps/native/src/lib/contact", () => ({
  openContactForm: vi.fn(async () => {}),
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => [],
  useRevealFocusedInput: () => undefined,
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  darkColors: {},
  useThemedStyles: () => ({
    colors: {},
    styles: new Proxy({}, { get: () => ({}) }),
  }),
}));
vi.mock("expo-apple-authentication", () => ({
  AppleAuthenticationButton: () => null,
  isAvailableAsync: async () => false,
}));
vi.mock("expo-crypto", () => ({}));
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
  buttons.length = 0;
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

const APPLE_LABEL = "Appleでサインイン";
const APPLE_NOTE =
  "Apple でメールアドレスを非公開にすると、ほかの方法で登録したアカウントとは別のアカウントになります。";

describe("Sign in with Apple on the web login screen", () => {
  async function render(props: { appleReady?: boolean }) {
    const { AuthPanel } = await import("../apps/web/src/components/AuthPanel");
    return renderToStaticMarkup(
      createElement(AuthPanel, {
        googleReady: true,
        emailReady: true,
        refresh: async () => undefined,
        ...props,
      }),
    );
  }
  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])(
    "shows the button and note only when appleReady=%s",
    async (ready, shown) => {
      const html = await render({ appleReady: ready });
      expect(html.includes(APPLE_LABEL)).toBe(shown);
      expect(html.includes(APPLE_NOTE)).toBe(shown);
      if (shown) {
        expect(html.indexOf(APPLE_LABEL)).toBeLessThan(
          html.indexOf("Googleでログイン"),
        );
        expect(html.indexOf(APPLE_NOTE)).toBeGreaterThan(
          html.indexOf("Googleでログイン"),
        );
        expect(html).toContain("<svg");
      }
    },
  );
  describe("pressing the button", () => {
    const fetchMock = vi.fn();
    const assign = vi.fn();
    beforeEach(() => {
      fetchMock.mockReset();
      assign.mockReset();
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("location", {
        origin: "https://kotoseto.example.test",
        search: "",
        pathname: "/",
        href: "https://kotoseto.example.test/",
        assign,
      });
    });
    async function press(url: string) {
      fetchMock.mockImplementation(async (path: string) => ({
        ok: true,
        status: 200,
        json: async () => (path === "/api/auth/sign-in/social" ? { url } : {}),
      }));
      await render({ appleReady: true });
      const apple = buttons.find((b) => b.className === "apple-button");
      expect(apple).toBeDefined();
      apple?.onClick?.();
      await vi.waitFor(() =>
        expect(
          fetchMock.mock.calls.some(
            ([path]) => path === "/api/auth/sign-in/social",
          ),
        ).toBe(true),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    async function socialBody(): Promise<Record<string, unknown>> {
      const call = fetchMock.mock.calls.find(
        ([path]) => path === "/api/auth/sign-in/social",
      );
      return JSON.parse(call?.[1].body);
    }
    it("posts the Apple provider and follows an appleid.apple.com URL", async () => {
      const target = "https://appleid.apple.com/auth/authorize?x=1";
      await press(target);
      const body = await socialBody();
      expect(body.provider).toBe("apple");
      // The same callbacks the Google button uses.
      // The Apple flow is parked on the redirect; use a fresh panel for Google.
      buttons.length = 0;
      await render({ appleReady: true });
      const google = buttons.find((b) => b.className === "google-button");
      fetchMock.mockClear();
      google?.onClick?.();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const googleBody = JSON.parse(
        fetchMock.mock.calls.find(
          ([path]) => path === "/api/auth/sign-in/social",
        )?.[1].body,
      );
      expect(body.callbackURL).toBe(googleBody.callbackURL);
      expect(body.errorCallbackURL).toBe(googleBody.errorCallbackURL);
      expect(assign).toHaveBeenCalledWith(target);
    });
    it.each([
      "http://appleid.apple.com/auth/authorize",
      "https://evil.example.test/auth/authorize",
      "https://appleid.apple.com.evil.test/auth",
      "https://accounts.google.com/o/oauth2",
    ])("refuses %s", async (url) => {
      await press(url);
      expect(assign).not.toHaveBeenCalled();
      expect(state.snapshot?.().error).toBe("認証先を確認できませんでした。");
    });
  });
});
