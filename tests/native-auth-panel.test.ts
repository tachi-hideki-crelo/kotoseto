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
  config: null as null | {
    googleReady: boolean;
    emailReady: boolean;
    appleReady?: boolean;
  },
  // The result of isAvailableAsync(), which an effect loads on a device.
  appleAvailable: false,
  dark: false,
  // Arguments of every setState call, by useState call order.
  setCalls: {} as Record<number, unknown[]>,
  appleButtons: [] as {
    buttonType: number;
    buttonStyle: number;
    onPress: () => void;
  }[],
  signInAsync: vi.fn(),
  digest: vi.fn(async (_algorithm: string, raw: string) => `sha256(${raw})`),
  presses: [] as Press[],
  openURL: vi.fn(async (_url: string) => true),
  openContactForm: vi.fn(async () => {}),
  social: vi.fn(async (_input: unknown) => ({ error: null })),
  fetch: vi.fn(async () => ({ data: { required: false } })),
  os: "ios",
  behaviors: [] as (string | undefined)[],
}));
// Server rendering needs a server snapshot; the first useState holds the
// /api/config result and the second the Apple availability that effects would
// otherwise load.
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
      // The order is part of the harness: 0 config, 1 Apple availability,
      // 2 Apple error. Fail loudly if AuthPanel's hooks move.
      if (index === 1 && initial !== false)
        throw new Error("useState #1 is no longer the Apple availability");
      if (index === 2 && initial !== null)
        throw new Error("useState #2 is no longer the Apple error");
      const [value, set] = actual.useState(
        index === 1
          ? (state.appleAvailable as T)
          : index === 0 && state.config
            ? (state.config as T)
            : initial,
      );
      return [
        value,
        (next: unknown) => {
          state.setCalls[index] = [...(state.setCalls[index] ?? []), next];
          (set as (v: unknown) => void)(next);
        },
      ] as [T, typeof set];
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
vi.mock("expo-apple-authentication", () => ({
  AppleAuthenticationButton: (props: {
    buttonType: number;
    buttonStyle: number;
    onPress: () => void;
  }) => {
    state.appleButtons.push(props);
    return createElement("button", { type: "button" });
  },
  AppleAuthenticationButtonType: { SIGN_IN: 0 },
  AppleAuthenticationButtonStyle: { WHITE: 0, WHITE_OUTLINE: 1, BLACK: 2 },
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
  isAvailableAsync: async () => state.appleAvailable,
  signInAsync: state.signInAsync,
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: state.digest,
  getRandomBytes: (count: number) => new Uint8Array(count).fill(171),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("react-native-webview", () => ({ WebView: host }));
vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://kotoseto.example.test",
  authClient: { signIn: { social: state.social }, $fetch: state.fetch },
}));
vi.mock("../apps/native/src/lib/contact", () => ({
  openContactForm: state.openContactForm,
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => [],
  useRevealFocusedInput: () => undefined,
}));
vi.mock("../apps/native/src/lib/theme", () => {
  const darkColors = { name: "dark" };
  return {
    darkColors,
    useThemedStyles: () => ({
      colors: state.dark ? darkColors : { name: "light" },
      styles: new Proxy({}, { get: () => ({}) }),
    }),
  };
});
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({ online: true, confirmSession: vi.fn() }),
}));

// The native panel requires its icon; resolve image assets to a stub id.
createRequire(import.meta.url).extensions[".png"] = (asset) => {
  Object.assign(asset, { exports: 1 });
};
async function render(
  mode: "login" | "register" | "reset" | "confirm" = "login",
  config: {
    googleReady: boolean;
    emailReady: boolean;
    appleReady?: boolean;
  } = { googleReady: true, emailReady: true },
) {
  state.mode = mode;
  state.config = config;
  state.stateIndex = 0;
  state.setCalls = {};
  state.presses = [];
  state.appleButtons = [];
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
  state.appleAvailable = false;
  state.dark = false;
  state.signInAsync.mockReset();
  state.fetch.mockClear();
  state.digest.mockClear();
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
  it("links to the contact form, also during the code entry", async () => {
    for (const mode of ["login", "confirm"] as const) {
      state.openContactForm.mockClear();
      await render(mode);
      const contact = link("お問い合わせ");
      expect(contact?.role).toBe("link");
      contact?.onPress();
      expect(state.openContactForm).toHaveBeenCalledTimes(1);
    }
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

// The Android screen as it was before Sign in with Apple existed (captured at
// main 482035c with Google and email ready, password toggle included).
const ANDROID_BEFORE_APPLE =
  "<div><div><div><div><span>コトセト</span><span>チームの仕事を、ひとつの場所に。</span><div><span>G　Googleでログイン</span></div><div><div><span>ログイン</span></div><div><span>新規登録</span></div></div><span>メールアドレス</span><span>パスワード</span><div><div><span>表示</span></div></div><div><span>メールアドレスでログイン</span></div><div><span>パスワードを忘れた方</span></div><span>はじめての方は「新規登録」から登録できます。</span><span>登録すると、<span>利用規約</span>と<span>プライバシーポリシー</span>に同意したことになります。</span><span>お困りのときは<span>お問い合わせ</span>からご連絡ください。</span></div></div></div></div>";
const APPLE_NOTE =
  "Apple でメールアドレスを非公開にすると、ほかの方法で登録したアカウントとは別のアカウントになります。";
const READY = { googleReady: true, emailReady: true, appleReady: true };
const text = (html: string) => html.replace(/<[^>]*>/g, "");

describe("native Sign in with Apple on iOS", () => {
  beforeEach(() => {
    state.os = "ios";
    state.appleAvailable = true;
  });
  it("shows the system button and the note when Apple is ready and available", async () => {
    const html = await render("login", READY);
    expect(state.appleButtons).toHaveLength(1);
    expect(state.appleButtons[0]?.buttonType).toBe(0);
    expect(text(html)).toContain(APPLE_NOTE);
  });
  it("uses the black button in light theme and the white one in dark", async () => {
    await render("login", READY);
    expect(state.appleButtons[0]?.buttonStyle).toBe(2);
    state.dark = true;
    await render("login", READY);
    expect(state.appleButtons[0]?.buttonStyle).toBe(0);
  });
  it.each([
    ["not ready", { googleReady: true, emailReady: true }, true],
    ["ready flag false", { ...READY, appleReady: false }, true],
    ["unavailable on this device", READY, false],
  ])("shows neither button nor note when %s", async (_n, config, available) => {
    state.appleAvailable = available;
    const html = await render("login", config);
    expect(state.appleButtons).toHaveLength(0);
    expect(text(html)).not.toContain(APPLE_NOTE);
  });
  it("signs in with the ID token, then sends the authorization code", async () => {
    state.signInAsync.mockResolvedValue({
      identityToken: "id-token",
      authorizationCode: "auth-code",
      fullName: { givenName: "太郎", familyName: "山田" },
    });
    await render("login", READY);
    state.appleButtons[0]?.onPress();
    await vi.waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    const request = state.signInAsync.mock.calls[0]?.[0];
    const raw = "ab".repeat(32);
    expect(request).toEqual({
      requestedScopes: [0, 1],
      nonce: `sha256(${raw})`,
    });
    expect(state.digest).toHaveBeenCalledWith("SHA-256", raw);
    expect(state.social).toHaveBeenCalledWith({
      provider: "apple",
      idToken: {
        token: "id-token",
        nonce: raw,
        user: { name: { firstName: "太郎", lastName: "山田" } },
      },
    });
    expect(state.fetch).toHaveBeenNthCalledWith(1, "/apple/native-token", {
      method: "POST",
      body: { authorizationCode: "auth-code" },
    });
    expect(state.social.mock.invocationCallOrder[0]).toBeLessThan(
      state.fetch.mock.invocationCallOrder[0] ?? 0,
    );
  });
  it("keeps the login when the authorization code cannot be stored", async () => {
    state.signInAsync.mockResolvedValue({
      identityToken: "id-token",
      authorizationCode: "auth-code",
      fullName: null,
    });
    state.fetch.mockRejectedValueOnce(new Error("offline"));
    await render("login", READY);
    state.appleButtons[0]?.onPress();
    // The confirmation check after the sign-in still runs.
    await vi.waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    expect(state.fetch).toHaveBeenNthCalledWith(1, "/apple/native-token", {
      method: "POST",
      body: { authorizationCode: "auth-code" },
    });
    expect(state.fetch).toHaveBeenLastCalledWith(
      "/confirmation/status",
      expect.anything(),
    );
  });
  it("shows no error and leaves the buttons enabled when the sheet is cancelled", async () => {
    state.signInAsync.mockRejectedValue(
      Object.assign(new Error("cancelled"), { code: "ERR_REQUEST_CANCELED" }),
    );
    await render("login", READY);
    state.appleButtons[0]?.onPress();
    await vi.waitFor(() => expect(state.signInAsync).toHaveBeenCalled());
    await vi.waitFor(() => expect(state.setCalls[2]).toEqual([null]));
    expect(state.social).not.toHaveBeenCalled();
    expect(state.fetch).not.toHaveBeenCalled();
    // The press is released: the button works again.
    state.appleButtons[0]?.onPress();
    await vi.waitFor(() => expect(state.signInAsync).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(state.setCalls[2]).toEqual([null, null]));
  });
  it("rejects a sheet result without an identity token", async () => {
    state.signInAsync.mockResolvedValue({
      identityToken: null,
      authorizationCode: "auth-code",
      fullName: null,
    });
    await render("login", READY);
    state.appleButtons[0]?.onPress();
    await vi.waitFor(() => expect(state.signInAsync).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(state.setCalls[2]).toEqual([
        null,
        "Apple でのログインに失敗しました。もう一度お試しください。",
      ]),
    );
    expect(state.social).not.toHaveBeenCalled();
    expect(state.fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["no full name", null],
    ["both name parts null", { givenName: null, familyName: null }],
  ])(
    "omits the user from the sign-in when Apple sends %s",
    async (_n, fullName) => {
      state.signInAsync.mockResolvedValue({
        identityToken: "id-token",
        authorizationCode: null,
        fullName,
      });
      await render("login", READY);
      state.appleButtons[0]?.onPress();
      await vi.waitFor(() => expect(state.social).toHaveBeenCalledTimes(1));
      expect(state.social).toHaveBeenCalledWith({
        provider: "apple",
        idToken: { token: "id-token", nonce: "ab".repeat(32) },
      });
    },
  );
});

describe("native Sign in with Apple on Android", () => {
  beforeEach(() => {
    state.os = "android";
  });
  it("renders exactly as before when Apple is not ready", async () => {
    expect(await render("login")).toBe(ANDROID_BEFORE_APPLE);
    expect(await render("login", { ...READY, appleReady: false })).toBe(
      ANDROID_BEFORE_APPLE,
    );
  });
  it("opens the browser sign-in like Google and shows the note", async () => {
    const html = await render("login", READY);
    expect(state.appleButtons).toHaveLength(0);
    expect(text(html)).toContain(APPLE_NOTE);
    link("Appleでサインイン")?.onPress();
    await vi.waitFor(() => expect(state.social).toHaveBeenCalledTimes(1));
    expect(state.social).toHaveBeenCalledWith({
      provider: "apple",
      callbackURL: "/",
      errorCallbackURL: `${ORIGIN}/`,
    });
  });
});
