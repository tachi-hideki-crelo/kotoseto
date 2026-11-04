import type { Snapshot } from "@taskroom/shared";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hooks, runEffects } from "./helpers/react-slots";

interface ButtonProps {
  onPress: () => void;
  disabled?: boolean;
}
const state = vi.hoisted(() => ({
  buttons: new Map<string, ButtonProps>(),
  avatars: [] as { id: string; name: string; image: string | null }[],
  editable: true,
  snapshot: null as Snapshot | null,
  refresh: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  uuid: 0,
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
vi.mock("expo-crypto", () => ({
  randomUUID: () => `operation-${++state.uuid}`,
}));
vi.mock("expo-router", () => ({ router: { back: vi.fn(), replace: vi.fn() } }));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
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
  api: { blocks: { list: state.list, remove: state.remove } },
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : "処理を完了できませんでした",
}));
vi.mock("../apps/native/src/components/Avatar", () => ({
  Avatar: ({ person }: { person: (typeof state.avatars)[number] }) => {
    state.avatars.push(person);
    return null;
  },
}));
vi.mock("../apps/native/src/components/SettingsMenu", () => ({
  SettingsHeader: ({ title }: { title: string }) =>
    createElement("h1", {}, title),
}));

// Loaded with importActual so the root type-check does not follow the native
// sources (the app's platform-aware TypeScript config checks them separately).
const { default: BlockedUsersRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/blocked-users");

const alice = {
  userId: "u-a",
  name: "アリス",
  image: "https://example.test/a.png",
  createdAt: "2026-11-01T00:00:00Z",
};
const bob = {
  userId: "u-b",
  name: "ボブ",
  image: null,
  createdAt: "2026-11-02T00:00:00Z",
};

async function render() {
  let html = "";
  for (let pass = 0; pass < 20; pass++) {
    hooks.index = 0;
    hooks.dirty = false;
    state.buttons.clear();
    state.avatars = [];
    html = renderToStaticMarkup(createElement(BlockedUsersRoute));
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
function deferred() {
  let resolve: () => void = () => {};
  let reject: (cause: unknown) => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function removeCalls() {
  return state.remove.mock.calls.map(([call]) => call);
}

beforeEach(() => {
  hooks.reset();
  state.uuid = 0;
  state.editable = true;
  state.avatars = [];
  vi.clearAllMocks();
  state.refresh.mockReset().mockResolvedValue(true);
  state.list.mockReset().mockResolvedValue([alice, bob]);
  state.remove.mockReset().mockResolvedValue({});
  state.snapshot = {
    user: { id: "self", name: "自分", email: "self@example.test", image: null },
  } as unknown as Snapshot;
});

describe("native blocked users", () => {
  it("lists blocked people with name and avatar", async () => {
    const html = await render();
    expect(html).toContain("ブロック中のユーザー");
    expect(html).toContain("アリス");
    expect(html).toContain("ボブ");
    expect(state.avatars).toEqual([
      { id: "u-a", name: "アリス", image: "https://example.test/a.png" },
      { id: "u-b", name: "ボブ", image: null },
    ]);
    expect(button("アリスのブロックを解除")).toBeDefined();
    expect(html).toContain("解除");
  });

  it("says when there is nobody blocked", async () => {
    state.list.mockResolvedValue([]);
    expect(await render()).toContain("ブロック中のユーザーはいません。");
  });

  it("shows the error and a retry when the list fails to load", async () => {
    state.list.mockRejectedValueOnce(new Error("読み込めませんでした"));
    const html = await render();
    expect(html).toContain("読み込めませんでした");
    expect(html).not.toContain("ブロック中のユーザーはいません。");
    button("再試行").onPress();
    const retried = await render();
    expect(state.list).toHaveBeenCalledTimes(2);
    expect(retried).toContain("アリス");
    expect(retried).not.toContain("読み込めませんでした");
  });

  it("unblocks one person and removes the row", async () => {
    await render();
    button("アリスのブロックを解除").onPress();
    const html = await render();
    expect(removeCalls()).toEqual([
      { userId: "u-a", operationId: "operation-1" },
    ]);
    expect(html).not.toContain("アリス");
    expect(html).toContain("ボブ");
    expect(state.refresh).toHaveBeenCalledWith(true);
  });

  it("does not surface a failing workspace reload after the unblock succeeded", async () => {
    state.refresh.mockRejectedValue(new Error("再読み込みの失敗"));
    await render();
    button("アリスのブロックを解除").onPress();
    const html = await render();
    expect(html).not.toContain("アリス");
    expect(html).not.toContain("再読み込みの失敗");
  });

  it("keeps a per-person operation id and error, and does not hold up another row", async () => {
    const inFlight = deferred();
    state.remove.mockReturnValueOnce(inFlight.promise);
    await render();
    button("アリスのブロックを解除").onPress();
    // Pressing again while A is in flight sends nothing.
    button("アリスのブロックを解除").onPress();
    await render();
    expect(removeCalls()).toHaveLength(1);
    expect(button("アリスのブロックを解除").disabled).toBe(true);
    expect(button("ボブのブロックを解除").disabled).toBe(false);
    inFlight.reject(new Error("通信できません"));
    const failed = await render();
    expect(failed).toContain(
      "アリスのブロックを解除できませんでした。通信できません",
    );
    expect(failed).toContain("アリス");
    expect(button("アリスのブロックを解除").disabled).toBe(false);
    // B has its own operation id and A's retry reuses A's.
    button("ボブのブロックを解除").onPress();
    await render();
    button("アリスのブロックを解除").onPress();
    const html = await render();
    expect(removeCalls()).toEqual([
      { userId: "u-a", operationId: "operation-1" },
      { userId: "u-b", operationId: "operation-2" },
      { userId: "u-a", operationId: "operation-1" },
    ]);
    expect(html).not.toContain("アリスのブロックを解除できませんでした");
    expect(html).not.toContain("アリス");
  });

  it("disables 解除 while offline", async () => {
    state.editable = false;
    await render();
    expect(button("アリスのブロックを解除").disabled).toBe(true);
    button("アリスのブロックを解除").onPress();
    await render();
    expect(state.remove).not.toHaveBeenCalled();
  });
});
