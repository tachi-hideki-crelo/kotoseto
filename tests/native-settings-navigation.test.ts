import type { Snapshot } from "@taskroom/shared";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppThemeProvider } from "../apps/native/src/lib/theme";

const state = vi.hoisted(() => ({
  buttons: new Map<string, { onPress: () => void; disabled?: boolean }>(),
  params: {} as { project?: string },
  router: {
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    canGoBack: vi.fn(() => true),
  },
  snapshot: null as Snapshot | null,
  logout: vi.fn(async () => {}),
  profile: null as { onLogout: () => Promise<void> } | null,
  wide: false,
  openHelpPage: vi.fn(),
}));
vi.mock("expo-router", () => ({
  router: state.router,
  useLocalSearchParams: () => state.params,
  useFocusEffect: () => {},
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress: () => void;
    disabled?: boolean;
  }) => {
    if (props.accessibilityLabel)
      state.buttons.set(props.accessibilityLabel, props);
    return createElement("button", { type: "button" }, props.children);
  },
  View: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  ScrollView: ({ children }: { children?: ReactNode }) =>
    createElement("main", {}, children),
  StyleSheet: { create: <T>(styles: T) => styles },
  useColorScheme: () => "light",
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
}));
vi.mock("../apps/native/src/lib/use-keyboard-visible", () => ({
  useKeyboardVisible: () => false,
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: state.snapshot,
    userId: state.snapshot?.user.id,
    editable: true,
    authInvalid: !state.snapshot,
    logout: state.logout,
    refresh: vi.fn(),
  }),
}));
vi.mock("../apps/native/src/lib/columns-context", () => ({
  ColumnProvider: ({ children }: { children: ReactNode }) => children,
  useColumns: () => ({
    wide: state.wide,
    columns: 1,
    preference: 2,
    setPreference: () => {},
    viewColumns: {},
    columnsForView: () => 1,
    setViewColumns: () => {},
  }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : "通信できませんでした",
}));
vi.mock("../apps/native/src/lib/help", () => ({
  openHelpPage: state.openHelpPage,
}));
vi.mock("../apps/native/src/lib/app-updates", () => ({
  installedAppVersion: async () => ({ version: "0.1.24", versionCode: 25 }),
}));
vi.mock("../apps/native/src/components/Avatar", () => ({
  Avatar: ({ person }: { person: { name: string } }) =>
    createElement("span", {}, person.name),
}));
vi.mock("../apps/native/src/components/ProfileSettings", () => ({
  ProfileSettings: (props: {
    onLogout: () => Promise<void>;
    links: ReactNode;
  }) => {
    state.profile = props;
    return createElement("div", {}, props.links);
  },
}));
// Load the real routes with their native host boundaries mocked. Their source
// is type-checked separately by the app's platform-aware TypeScript config.
const { default: ProfileRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/profile");
const { default: SettingsRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/settings");
function render(component: typeof SettingsRoute | typeof ProfileRoute) {
  return renderToStaticMarkup(
    createElement(
      AppThemeProvider,
      { mode: "light" },
      createElement(component),
    ),
  );
}
beforeEach(() => {
  state.buttons.clear();
  state.params = {};
  state.profile = null;
  state.wide = false;
  vi.clearAllMocks();
  state.router.canGoBack.mockReturnValue(true);
  state.snapshot = {
    user: { id: "self", name: "自分", email: "self@example.test", image: null },
    projects: [{ id: "joined-project" }],
    chatStates: { "joined-project": { unread: 2 } },
  } as unknown as Snapshot;
});
describe("native settings and my page navigation", () => {
  it("opens each setting separately and keeps account actions in the profile", () => {
    const html = render(SettingsRoute);
    const routes = [
      ["プロフィール", "navigate", "/profile"],
      ["ブロック中のユーザー", "push", "/blocked-users"],
      [
        "表示テーマ",
        "push",
        { pathname: "/display-settings", params: { section: "theme" } },
      ],
      [
        "完了したタスクの表示",
        "push",
        { pathname: "/display-settings", params: { section: "completed" } },
      ],
      [
        "タスクの概要カード",
        "push",
        { pathname: "/display-settings", params: { section: "summary" } },
      ],
      ["定期タスクの管理", "push", "/recurring-tasks"],
      ["プッシュ通知", "push", "/push-settings"],
      ["Googleカレンダー連携", "push", "/google-calendar"],
    ] as const;
    for (const [title, method, destination] of routes) {
      vi.clearAllMocks();
      expect(state.buttons.has(title)).toBe(true);
      state.buttons.get(title)?.onPress();
      expect(state.router[method]).toHaveBeenCalledExactlyOnceWith(destination);
    }
    expect(html).toContain("このスマホへのお知らせをオン・オフにします");
    expect(html).toContain("ブロックした人の確認と解除");
    expect(html).not.toContain("プロフィールを保存");
    expect(state.buttons.has("ログアウト")).toBe(false);
    expect(html).not.toContain("広い画面のカラム数");
  });
  it("opens the usage guide and the welcome guide from the help section", () => {
    const html = render(SettingsRoute);
    expect(html).toContain("ヘルプ");
    expect(html).toContain("機能の使い方とよくある質問");
    state.buttons.get("使い方ガイド")?.onPress();
    expect(state.openHelpPage).toHaveBeenCalledOnce();
    state.buttons.get("はじめの説明をもう一度見る")?.onPress();
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith({
      pathname: "/welcome",
      params: { replay: "1" },
    });
  });
  it("shows the attachment storage as an information row that cannot be pressed", () => {
    const html = render(SettingsRoute);
    expect(html).toContain("添付の容量");
    expect(html).toContain("読み込んでいます");
    expect(state.buttons.has("添付の容量")).toBe(false);
  });
  it("offers the column setting only on wide screens", () => {
    state.wide = true;
    const html = render(SettingsRoute);
    expect(html).toContain("広い画面のカラム数");
    state.buttons.get("広い画面のカラム数")?.onPress();
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith({
      pathname: "/display-settings",
      params: { section: "columns" },
    });
  });
  it("opens widgets and history from my page, with the joined project context", () => {
    state.params = { project: "joined-project" };
    render(ProfileRoute);
    state.buttons.get("ウィジェット設定")?.onPress();
    expect(state.router.push).toHaveBeenLastCalledWith("/widgets");
    state.buttons.get("過去のタスク")?.onPress();
    expect(state.router.push).toHaveBeenLastCalledWith({
      pathname: "/",
      params: { mode: "history", project: "joined-project" },
    });
    state.buttons.get("設定を開く")?.onPress();
    expect(state.router.push).toHaveBeenLastCalledWith("/settings");
    state.buttons.get("チャット、未読2件")?.onPress();
    expect(state.router.navigate).toHaveBeenLastCalledWith({
      pathname: "/",
      params: {
        mode: "chat",
        project: undefined,
        widget: undefined,
        message: undefined,
        month: undefined,
      },
    });
  });
  it("rejects a foreign project link and scopes task creation to a joined project", () => {
    state.params = { project: "foreign-project" };
    render(ProfileRoute);
    state.buttons.get("過去のタスク")?.onPress();
    expect(state.router.push).toHaveBeenLastCalledWith({
      pathname: "/",
      params: { mode: "history", project: undefined },
    });
    state.buttons.get("タスクを追加")?.onPress();
    expect(state.router.push).toHaveBeenLastCalledWith({
      pathname: "/task/[id]",
      params: { id: "new", projectId: "joined-project" },
    });
  });
  it("returns to the login route only after logout finishes", async () => {
    render(ProfileRoute);
    let release = () => {};
    state.logout.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const operation = state.profile?.onLogout();
    await state.profile?.onLogout();
    expect(state.logout).toHaveBeenCalledOnce();
    expect(state.router.replace).not.toHaveBeenCalled();
    release();
    await operation;
    expect(state.logout).toHaveBeenCalledOnce();
    expect(state.router.replace).toHaveBeenCalledExactlyOnceWith("/");
  });
  it("does not navigate away when logout fails", async () => {
    render(ProfileRoute);
    state.logout.mockRejectedValueOnce(new Error("Network error"));
    await expect(state.profile?.onLogout()).rejects.toThrow("Network error");
    expect(state.router.replace).not.toHaveBeenCalled();
  });
  it("falls back to home when opened without a navigation stack", () => {
    state.router.canGoBack.mockReturnValue(false);
    render(SettingsRoute);
    state.buttons.get("戻る")?.onPress();
    expect(state.router.replace).toHaveBeenCalledExactlyOnceWith("/");
    expect(state.router.back).not.toHaveBeenCalled();
  });
  it("hides personal controls if no authenticated snapshot is available", () => {
    state.snapshot = null;
    expect(render(SettingsRoute)).toContain("ログインし直してください。");
    expect(state.buttons.has("プッシュ通知")).toBe(false);
    expect(render(ProfileRoute)).toContain("ログインし直してください。");
    expect(state.profile).toBeNull();
    expect(state.buttons.has("過去のタスク")).toBe(false);
  });
});
