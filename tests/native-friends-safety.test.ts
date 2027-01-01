import type { Snapshot } from "@taskroom/shared";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hooks, runEffects } from "./helpers/react-slots";

interface ButtonProps {
  onPress: () => void;
  disabled?: boolean;
}
interface SheetProps {
  snapshot: Snapshot;
  target: { userId: string; name: string; messageId?: string };
  visible: boolean;
  disabled: boolean;
  onClose: () => void;
  onDone: (text: string) => void;
  onChanged: () => void;
}
const state = vi.hoisted(() => ({
  buttons: new Map<string, ButtonProps>(),
  sheet: null as SheetProps | null,
  params: { id: "p1" },
  snapshot: null as Snapshot | null,
  editable: true,
  refresh: vi.fn(),
  friendsList: vi.fn(),
  candidates: vi.fn(),
  received: vi.fn(),
  router: { back: vi.fn(), replace: vi.fn(), setParams: vi.fn() },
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
  Platform: { OS: "ios" },
  View: host,
  ScrollView: host,
  Text: ({ children }: HostProps) => createElement("span", {}, children),
  TextInput: () => null,
  ActivityIndicator: () => null,
  StyleSheet: { create: <T>(styles: T) => styles },
  Pressable: (
    props: HostProps & ButtonProps & { accessibilityLabel?: string },
  ) => {
    const label =
      props.accessibilityLabel ??
      renderToStaticMarkup(createElement(host, {}, props.children)).replace(
        /<[^>]*>/g,
        "",
      );
    state.buttons.set(label, props);
    return createElement("button", { type: "button" }, props.children);
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: { getItemSync: () => null, setItemSync: vi.fn() },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "operation-id" }));
vi.mock("expo-router", () => ({
  router: state.router,
  useLocalSearchParams: () => state.params,
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useKeyboardSafeEdges: () => undefined,
  useRevealFocusedInput: () => undefined,
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    data: state.snapshot,
    userId: state.snapshot?.user.id,
    editable: state.editable,
    authInvalid: false,
    error: null,
    refresh: state.refresh,
  }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    friends: { list: state.friendsList, candidates: state.candidates },
    invitations: { received: state.received },
  },
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : "処理を完了できませんでした",
}));
vi.mock("../apps/native/src/components/Avatar", () => ({
  Avatar: () => null,
}));
vi.mock("../apps/native/src/components/FriendPrompt", () => ({
  FriendPrompt: () => null,
}));
vi.mock("../apps/native/src/components/SettingsMenu", () => ({
  SettingsHeader: () => null,
}));
vi.mock("../apps/native/src/components/ModalSheet", () => ({
  ModalSheet: () => null,
}));
vi.mock("../apps/native/src/components/ConfirmActionSheet", () => ({
  ConfirmActionSheet: () => null,
}));
vi.mock("../apps/native/src/components/ProjectInvitation", () => ({
  ProjectInvitation: () => null,
}));
vi.mock("../apps/native/src/components/CompletionNotificationSetting", () => ({
  CompletionNotificationSetting: () => null,
}));
// The real sheet is covered by native-safety-sheet.test.ts; here only the
// props each screen hands to it matter.
vi.mock("../apps/native/src/components/SafetySheet", () => ({
  SafetySheet: (props: SheetProps) => {
    state.sheet = props;
    return null;
  },
}));

// Loaded with importActual so the root type-check does not follow the native
// sources (the app's platform-aware TypeScript config checks them separately).
type Route = { default: ComponentType };
const { default: FriendsRoute } = await vi.importActual<Route>(
  "../apps/native/src/app/friends",
);
const { default: ProjectRoute } = await vi.importActual<Route>(
  "../apps/native/src/app/project/[id]",
);

function person(id: string, name: string) {
  return {
    id,
    name,
    email: `${id}@example.test`,
    image: null,
    projectId: "p1",
    role: "member",
  };
}
const friend = {
  id: "f1",
  email: "friend@example.test",
  name: "友だち",
  image: null,
  userId: "u-friend",
  createdAt: "2026-11-01T00:00:00Z",
};
const externalFriend = {
  ...friend,
  id: "f2",
  name: "外部の友だち",
  userId: null,
};
const invitation = {
  id: "i1",
  projectName: "招待先",
  expiresAt: "2026-12-01T00:00:00Z",
  inviter: {
    id: "u-inviter",
    name: "招待者",
    email: "inviter@example.test",
    image: null,
    source: { invitationId: "i1" },
  },
};
const anonymousInvitation = { ...invitation, id: "i2", inviter: null };

async function render(route: ComponentType) {
  let html = "";
  for (let pass = 0; pass < 20; pass++) {
    hooks.index = 0;
    hooks.dirty = false;
    state.buttons.clear();
    state.sheet = null;
    html = renderToStaticMarkup(createElement(route));
    const ran = runEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!ran && !hooks.dirty) break;
  }
  return html;
}
function button(label: string) {
  const found = state.buttons.get(label);
  if (!found) throw new Error(`no button: ${label}`);
  return found;
}
function sheet() {
  if (!state.sheet) throw new Error("no safety sheet");
  return state.sheet;
}
function safetyButtons() {
  return [...state.buttons.keys()].filter((label) =>
    label.endsWith("の通報・ブロック"),
  );
}

beforeEach(() => {
  hooks.reset();
  state.buttons.clear();
  state.sheet = null;
  state.editable = true;
  state.params = { id: "p1" };
  vi.clearAllMocks();
  state.refresh.mockReset().mockResolvedValue(true);
  state.friendsList
    .mockReset()
    .mockResolvedValue({ friends: [friend, externalFriend], nextCursor: null });
  state.candidates
    .mockReset()
    .mockResolvedValue({ candidates: [], nextCursor: null });
  state.received
    .mockReset()
    .mockResolvedValue({ invitations: [invitation, anonymousInvitation] });
  state.snapshot = {
    user: { id: "self", name: "自分", email: "self@example.test", image: null },
    serverTime: "2026-11-04T00:00:00Z",
    projects: [
      {
        id: "p1",
        name: "制作",
        description: "",
        color: "#3b82f6",
        emoji: null,
        hostId: "self",
      },
    ],
    people: [
      person("self", "自分"),
      person("u-blocked", "ブロック済みの人"),
      person("u-other", "ほかの人"),
    ],
    blockedUserIds: ["u-blocked"],
    friendUserIds: [],
    workspace: { id: "w1" },
  } as unknown as Snapshot;
});

describe("friends list safety", () => {
  it("offers 通報・ブロック on a friend and on a received invitation", async () => {
    await render(FriendsRoute);
    expect(sheet).toThrow("no safety sheet");
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    expect(sheet().target).toEqual({ userId: "u-friend", name: "友だち" });
    expect(sheet().visible).toBe(true);
    expect(sheet().disabled).toBe(false);
    expect(sheet().snapshot).toBe(state.snapshot);
    button("招待者の通報・ブロック").onPress();
    await render(FriendsRoute);
    expect(sheet().target).toEqual({ userId: "u-inviter", name: "招待者" });
    expect(sheet().visible).toBe(true);
  });

  it("offers nothing for a friend without userId or an invitation without inviter", async () => {
    await render(FriendsRoute);
    expect(safetyButtons().sort()).toEqual([
      "友だちの通報・ブロック",
      "招待者の通報・ブロック",
    ]);
    expect(state.buttons.has("外部の友だちの通報・ブロック")).toBe(false);
  });

  it("hides blocked people from チームのメンバー", async () => {
    const html = await render(FriendsRoute);
    expect(html).not.toContain("ブロック済みの人");
    expect(state.buttons.has("ブロック済みの人をともだちリストに追加")).toBe(
      false,
    );
    expect(html).toContain("ほかの人");
    expect(state.buttons.has("ほかの人をともだちリストに追加")).toBe(true);
  });

  it("says so when every チームのメンバー row is hidden", async () => {
    expect(await render(FriendsRoute)).not.toContain(
      "追加できるメンバーはいません。",
    );
    state.snapshot = {
      ...state.snapshot,
      people: [person("self", "自分"), person("u-blocked", "ブロック済みの人")],
    } as unknown as Snapshot;
    const html = await render(FriendsRoute);
    expect(html).toContain("追加できるメンバーはいません。");
    expect(html).not.toContain("ブロック済みの人");
  });

  it("keeps the sheet target after closing and passes the offline state", async () => {
    state.editable = false;
    await render(FriendsRoute);
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    expect(sheet().disabled).toBe(true);
    sheet().onClose();
    await render(FriendsRoute);
    expect(sheet().visible).toBe(false);
    expect(sheet().target).toEqual({ userId: "u-friend", name: "友だち" });
  });

  it("keeps the outcome text after the blocked friend's row is gone", async () => {
    await render(FriendsRoute);
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    state.friendsList.mockResolvedValue({
      friends: [externalFriend],
      nextCursor: null,
    });
    sheet().onDone("ブロックしました");
    sheet().onClose();
    sheet().onChanged();
    const html = await render(FriendsRoute);
    expect(state.friendsList).toHaveBeenCalledTimes(2);
    expect(state.refresh).toHaveBeenCalledWith(true);
    expect(state.buttons.has("友だちの通報・ブロック")).toBe(false);
    expect(html).toContain("ブロックしました");
    expect(sheet().target.userId).toBe("u-friend");
    expect(sheet().visible).toBe(false);
  });

  it("clears the previous outcome text when another menu opens", async () => {
    await render(FriendsRoute);
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    sheet().onDone("ブロックしました");
    sheet().onClose();
    expect(await render(FriendsRoute)).toContain("ブロックしました");
    button("招待者の通報・ブロック").onPress();
    expect(await render(FriendsRoute)).not.toContain("ブロックしました");
  });

  it("never surfaces or throws a failing reload after the action succeeded", async () => {
    await render(FriendsRoute);
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    state.refresh.mockRejectedValue(new Error("再読み込みの失敗"));
    state.friendsList.mockRejectedValue(new Error("一覧の失敗"));
    sheet().onDone("通報を受け付けました。できるだけ早く確認します。");
    let returned: unknown;
    expect(() => {
      returned = sheet().onChanged();
    }).not.toThrow();
    await expect(Promise.resolve(returned)).resolves.toBeUndefined();
    const html = await render(FriendsRoute);
    expect(state.friendsList).toHaveBeenCalledTimes(2);
    expect(html).not.toContain("再読み込みの失敗");
    expect(html).not.toContain("一覧の失敗");
    expect(html).toContain("通報を受け付けました。");
    expect(state.buttons.has("再試行")).toBe(false);
  });

  it("stays quiet for the reload even while an unrelated load is still in flight", async () => {
    await render(FriendsRoute);
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    let release: (value: unknown) => void = () => undefined;
    state.friendsList
      .mockReset()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      )
      .mockRejectedValue(new Error("一覧の失敗"));
    state.snapshot = {
      ...state.snapshot,
      serverTime: "2026-11-04T00:01:00Z",
    } as unknown as Snapshot;
    await render(FriendsRoute);
    expect(state.friendsList).toHaveBeenCalledTimes(1);
    sheet().onDone("通報を受け付けました。できるだけ早く確認します。");
    sheet().onChanged();
    const html = await render(FriendsRoute);
    expect(state.friendsList).toHaveBeenCalledTimes(2);
    release({ friends: [friend], nextCursor: null });
    const later = await render(FriendsRoute);
    expect(html).not.toContain("一覧の失敗");
    expect(later).not.toContain("一覧の失敗");
  });

  it("reports a failing load after the quiet reload has been used", async () => {
    await render(FriendsRoute);
    button("友だちの通報・ブロック").onPress();
    await render(FriendsRoute);
    state.friendsList.mockReset().mockRejectedValue(new Error("一覧の失敗"));
    sheet().onChanged();
    expect(await render(FriendsRoute)).not.toContain("一覧の失敗");
    state.snapshot = {
      ...state.snapshot,
      serverTime: "2026-11-04T00:02:00Z",
    } as unknown as Snapshot;
    expect(await render(FriendsRoute)).toContain("一覧の失敗");
  });

  it("still reports a failing load that no safety action triggered", async () => {
    state.friendsList.mockRejectedValue(new Error("一覧の失敗"));
    const html = await render(FriendsRoute);
    expect(html).toContain("一覧の失敗");
    expect(state.buttons.has("再試行")).toBe(true);
  });
});

describe("project member safety", () => {
  async function openProject() {
    return render(ProjectRoute);
  }

  it("offers 通報・ブロック on other members and hands the member to the sheet", async () => {
    await openProject();
    button("ほかの人の通報・ブロック").onPress();
    await openProject();
    expect(sheet().target).toEqual({ userId: "u-other", name: "ほかの人" });
    expect(sheet().visible).toBe(true);
    expect(sheet().disabled).toBe(false);
    expect(sheet().snapshot).toBe(state.snapshot);
  });

  it("offers no menu on the user's own member row", async () => {
    await openProject();
    expect(state.buttons.has("自分の通報・ブロック")).toBe(false);
    expect(safetyButtons()).toEqual([
      "ブロック済みの人の通報・ブロック",
      "ほかの人の通報・ブロック",
    ]);
  });

  it("hides ともだちリストに追加 for a blocked member but keeps the menu", async () => {
    await openProject();
    expect(state.buttons.has("ブロック済みの人をともだちリストに追加")).toBe(
      false,
    );
    expect(state.buttons.has("ブロック済みの人の通報・ブロック")).toBe(true);
    expect(state.buttons.has("ほかの人をともだちリストに追加")).toBe(true);
  });

  it("shows the outcome text and reloads quietly, even when the reload fails", async () => {
    await openProject();
    button("ほかの人の通報・ブロック").onPress();
    await openProject();
    state.refresh.mockRejectedValue(new Error("再読み込みの失敗"));
    sheet().onDone("ブロックしました");
    let returned: unknown;
    expect(() => {
      returned = sheet().onChanged();
    }).not.toThrow();
    await expect(Promise.resolve(returned)).resolves.toBeUndefined();
    const html = await openProject();
    expect(state.refresh).toHaveBeenCalledWith(true);
    expect(html).toContain("ブロックしました");
    expect(html).not.toContain("再読み込みの失敗");
  });

  it("shows the outcome text on the member's own row and nowhere else", async () => {
    await openProject();
    button("ほかの人の通報・ブロック").onPress();
    await openProject();
    sheet().onDone("ブロックしました");
    state.snapshot = {
      ...state.snapshot,
      blockedUserIds: ["u-blocked", "u-other"],
    } as unknown as Snapshot;
    const html = await openProject();
    expect(html.split("ブロックしました")).toHaveLength(2);
    const text = html.indexOf("ブロックしました");
    expect(text).toBeGreaterThan(html.indexOf("ほかの人"));
    // 行の最後の子であり、次の行や下の欄の手前にはこの行しかない。
    expect(html.slice(html.indexOf("ほかの人"), text)).not.toContain(
      "ブロック済みの人",
    );
    expect(html.indexOf("ブロック済みの人")).toBeLessThan(
      html.indexOf("ほかの人"),
    );
    expect(state.buttons.has("ほかの人をともだちリストに追加")).toBe(false);
  });

  it("clears the outcome text when another member's sheet opens", async () => {
    await openProject();
    button("ほかの人の通報・ブロック").onPress();
    await openProject();
    sheet().onDone("ブロックしました");
    sheet().onClose();
    expect(await openProject()).toContain("ブロックしました");
    button("ブロック済みの人の通報・ブロック").onPress();
    expect(await openProject()).not.toContain("ブロックしました");
  });
});
