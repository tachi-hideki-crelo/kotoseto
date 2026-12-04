import type { Snapshot } from "@taskroom/shared";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  buttons: new Map<string, { onPress: () => void; disabled?: boolean }>(),
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  openURL: vi.fn(async (_url: string) => {}),
}));
vi.mock("expo-router", () => ({ router: state.router }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Linking: { openURL: state.openURL },
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress: () => void;
  }) => {
    if (props.accessibilityLabel)
      state.buttons.set(props.accessibilityLabel, props);
    return createElement("button", { type: "button" }, props.children);
  },
  View: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  StyleSheet: { create: <T>(styles: T) => styles },
  useColorScheme: () => "light",
}));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://kotoseto.example",
}));

const { AppThemeProvider } = await import("../apps/native/src/lib/theme");
const { WelcomeGuideScreen } = await import(
  "../apps/native/src/components/WelcomeGuideScreen"
);
const { FirstProjectPrompt } = await import(
  "../apps/native/src/components/FirstProjectPrompt"
);
const {
  finishWelcome,
  markOpenedByNotification,
  markWelcomeDismissed,
  notificationLaunch,
  openedByNotification,
  rememberHomeLink,
  shouldShowWelcome,
  swipeStep,
  welcomeDismissed,
} = await import("../apps/native/src/lib/welcome-guide");
const { openHelpPage } = await import("../apps/native/src/lib/help");

const themed = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(AppThemeProvider, { mode: "light" }, node),
  );
beforeEach(() => {
  state.buttons.clear();
  vi.clearAllMocks();
});

describe("rememberHomeLink", () => {
  it("notices every parameter a widget or notification link opens", () => {
    for (const name of [
      "project",
      "mode",
      "message",
      "note",
      "widget",
      "month",
    ])
      expect(rememberHomeLink(false, { [name]: "x" }), name).toBe(true);
    expect(rememberHomeLink(false, {})).toBe(false);
  });
  // The home clears the parameters once it has opened the link; the guide
  // must not then open on top of what the link showed.
  it("keeps remembering the link after its parameters are cleared", () => {
    const seen = rememberHomeLink(false, { mode: "chat", project: "p" });
    expect(rememberHomeLink(seen, {})).toBe(true);
  });
});

// A task notification opens /task/[id] directly, so the home sees no link
// parameters; the notification handler marks the session instead.
describe("openedByNotification", () => {
  it("stays marked for the rest of the session once a notification opens", () => {
    expect(openedByNotification()).toBe(false);
    markOpenedByNotification();
    expect(openedByNotification()).toBe(true);
  });
});

describe("notificationLaunch", () => {
  const response = (data: Record<string, unknown>) =>
    ({ notification: { request: { content: { data } } } }) as never;
  it("is a tapped notification that opens a screen", () => {
    expect(notificationLaunch(response({ notificationId: "n1" }))).toBe(true);
    expect(notificationLaunch(response({}))).toBe(false);
    expect(notificationLaunch(null)).toBe(false);
    expect(notificationLaunch(undefined)).toBe(false);
  });
});

describe("swipeStep", () => {
  it("pages on a long horizontal swipe", () => {
    expect(swipeStep(-60, 5)).toBe(1);
    expect(swipeStep(60, -5)).toBe(-1);
  });
  it("ignores short or mostly vertical moves", () => {
    expect(swipeStep(-30, 0)).toBe(0);
    expect(swipeStep(-60, 90)).toBe(0);
    expect(swipeStep(60, -61)).toBe(0);
  });
});

describe("shouldShowWelcome", () => {
  const snapshot = (guides?: Snapshot["guides"]) =>
    ({ guides }) as unknown as Snapshot;
  const show = (overrides: Partial<Parameters<typeof shouldShowWelcome>[0]>) =>
    shouldShowWelcome({
      snapshot: snapshot({ welcome: false }),
      editable: true,
      dismissed: false,
      deepLink: false,
      ...overrides,
    });
  it("shows for someone who has not closed it, online, on the plain home", () => {
    expect(show({})).toBe(true);
  });
  it("stays hidden when seen, unknown, read-only, handled or deep linked", () => {
    expect(show({ snapshot: snapshot({ welcome: true }) })).toBe(false);
    expect(show({ snapshot: snapshot(undefined) })).toBe(false);
    expect(show({ snapshot: null })).toBe(false);
    expect(show({ editable: false })).toBe(false);
    expect(show({ dismissed: true })).toBe(false);
    expect(show({ deepLink: true })).toBe(false);
  });
  it("remembers a handled guide per account for the app session", () => {
    expect(welcomeDismissed("someone")).toBe(false);
    markWelcomeDismissed("someone");
    expect(welcomeDismissed("someone")).toBe(true);
    expect(welcomeDismissed("someone-else")).toBe(false);
  });
});

describe("finishWelcome", () => {
  it("records the mobile guide, ignores a failed request and refreshes", async () => {
    const dismiss = vi.fn(async () => {
      throw new Error("offline");
    });
    const refresh = vi.fn(async () => true);
    await finishWelcome({ userId: "closer", replay: false, dismiss, refresh });
    expect(dismiss).toHaveBeenCalledExactlyOnceWith({
      guide: "welcome",
      platform: "mobile",
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(welcomeDismissed("closer")).toBe(true);
  });
  // The route calls it with void, so a failed refresh must not reject.
  it("settles even when the refresh fails", async () => {
    const dismiss = vi.fn(async () => ({ ok: true as const }));
    const refresh = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      finishWelcome({ userId: "refresher", replay: false, dismiss, refresh }),
    ).resolves.toBeUndefined();
  });
  it("records nothing when the guide was reopened from the settings", async () => {
    const dismiss = vi.fn(async () => ({ ok: true as const }));
    const refresh = vi.fn(async () => true);
    await finishWelcome({ userId: "replayer", replay: true, dismiss, refresh });
    expect(dismiss).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    // Seen once in this session, it does not also open on its own later.
    expect(welcomeDismissed("replayer")).toBe(true);
  });
});

describe("WelcomeGuideScreen", () => {
  const render = (hasProjects: boolean, initialIndex: number) =>
    themed(
      createElement(WelcomeGuideScreen, {
        hasProjects,
        initialIndex,
        onClose: () => {},
      }),
    );
  it("starts on the first card with the mobile copy", () => {
    const html = render(false, 0);
    expect(html).toContain("はじめての方へ");
    expect(html).toContain("コトセトへようこそ");
    expect(html).toContain("1 / 4");
    expect(state.buttons.has("スキップ")).toBe(true);
    expect(state.buttons.has("次へ")).toBe(true);
    expect(state.buttons.has("戻る")).toBe(false);
  });
  it("offers to create a project on the last card when there is none", () => {
    const onClose = vi.fn();
    themed(
      createElement(WelcomeGuideScreen, {
        hasProjects: false,
        initialIndex: 3,
        onClose,
      }),
    );
    expect(state.buttons.has("はじめる")).toBe(false);
    state.buttons.get("プロジェクトを作成")?.onPress();
    expect(onClose).toHaveBeenLastCalledWith("create");
    state.buttons.get("あとで")?.onPress();
    expect(onClose).toHaveBeenLastCalledWith("done");
  });
  it("just starts on the last card when there are projects", () => {
    const html = render(true, 3);
    expect(html).toContain("4 / 4");
    expect(state.buttons.has("はじめる")).toBe(true);
    expect(state.buttons.has("プロジェクトを作成")).toBe(false);
  });
  it("tells where to create a project on the phone", () => {
    expect(render(false, 1)).toContain("ホームの上の「＋ 作成」から作れます。");
  });
});

describe("FirstProjectPrompt", () => {
  it("invites someone with no project to create the first one", () => {
    const html = themed(createElement(FirstProjectPrompt));
    expect(html).toContain("最初のプロジェクトをつくりましょう");
    expect(html).toContain(
      "自分のタスクから始めて、あとからメンバーを招待できます。",
    );
    state.buttons.get("プロジェクトを作成")?.onPress();
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith({
      pathname: "/project/[id]",
      params: { id: "new" },
    });
  });
});

describe("openHelpPage", () => {
  it("opens the web help page in the browser", () => {
    openHelpPage();
    expect(state.openURL).toHaveBeenCalledExactlyOnceWith(
      "https://kotoseto.example/help",
    );
  });
});
