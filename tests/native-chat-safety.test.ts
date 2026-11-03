import type {
  Attachment,
  ChatPage,
  ChatThreadPage,
  Snapshot,
  ThreadMessage,
} from "@taskroom/shared";
import {
  type ComponentType,
  createElement,
  type ReactNode,
  type RefObject,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type HostProps = { children?: ReactNode };
interface PressProps extends HostProps {
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityState?: { expanded?: boolean };
  hitSlop?: unknown;
}
interface SheetProps {
  target: { userId: string; name: string; messageId?: string };
  visible: boolean;
  disabled: boolean;
  onClose: () => void;
  onDone: (text: string) => void;
  onChanged: () => void;
}
const state = vi.hoisted(() => ({
  // Hook slots, indexed by call order; render() replays them like React does.
  // Slots 0, 1, 2 and 13 of ThreadChat are feed, thread, threadId and result.
  slots: [] as unknown[],
  slotIndex: 0,
  dirty: false,
  rows: [] as string[],
  presses: [] as PressProps[],
  sheet: null as SheetProps | null,
  sheetKey: null as string | null,
  refresh: vi.fn(async () => true),
  push: vi.fn(),
  // Opt-in "live" mode for the few tests that need refs, memoized callbacks
  // and effects to persist between renders. Off, the hooks behave as in a
  // static render (refs fresh each render, effects never run).
  live: false,
  hookIndex: 0,
  hooks: [] as unknown[],
  effects: [] as { deps: unknown[] | undefined; cleanup: unknown }[],
  pendingEffects: [] as (() => void)[],
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useState: <T>(initial: T) => {
      const index = state.slotIndex++;
      if (!(index in state.slots))
        state.slots[index] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      return [
        state.slots[index] as T,
        (next: T | ((current: T) => T)) => {
          const current = state.slots[index] as T;
          const value =
            typeof next === "function"
              ? (next as (current: T) => T)(current)
              : next;
          if (!Object.is(value, current)) state.dirty = true;
          state.slots[index] = value;
        },
      ];
    },
    // These never touch state.slots, so seed()'s useState indexes are unaffected.
    useRef: <T>(initial: T) => {
      if (!state.live) return actual.useRef(initial);
      const index = state.hookIndex++;
      if (!(index in state.hooks)) state.hooks[index] = { current: initial };
      return state.hooks[index] as { current: T };
    },
    useCallback: <T>(fn: T, deps: unknown[]) => {
      if (!state.live) return fn;
      const index = state.hookIndex++;
      const kept = state.hooks[index] as { fn: T; deps: unknown[] } | undefined;
      if (kept?.deps.every((dep, i) => Object.is(dep, deps[i]))) return kept.fn;
      state.hooks[index] = { fn, deps };
      return fn;
    },
    useEffect: (run: () => unknown, deps?: unknown[]) => {
      if (!state.live) return;
      const index = state.hookIndex++;
      const kept = state.effects[index];
      if (
        kept?.deps &&
        deps &&
        kept.deps.every((dep, i) => Object.is(dep, deps[i]))
      )
        return;
      const entry = { deps, cleanup: kept?.cleanup };
      state.effects[index] = entry;
      state.pendingEffects.push(() => {
        if (typeof entry.cleanup === "function") entry.cleanup();
        entry.cleanup = run();
      });
    },
  };
});
const host = ({ children }: HostProps) => createElement("div", {}, children);
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({
    children,
    accessibilityLiveRegion,
    testID,
  }: HostProps & { accessibilityLiveRegion?: string; testID?: string }) =>
    createElement(
      "div",
      { "data-live": accessibilityLiveRegion, "data-testid": testID },
      children,
    ),
  Text: ({ children }: HostProps) => createElement("span", {}, children),
  ScrollView: host,
  TextInput: host,
  ActivityIndicator: () => null,
  FlatList: (props: {
    ListHeaderComponent?: ReactNode;
    ref: RefObject<unknown>;
    data: ThreadMessage[];
    renderItem: (item: { item: ThreadMessage; index: number }) => ReactNode;
  }) => {
    props.ref.current = { scrollToEnd() {} };
    state.rows = props.data.map((item, index) =>
      renderToStaticMarkup(props.renderItem({ item, index })),
    );
    return createElement(
      "section",
      {},
      props.ListHeaderComponent,
      state.rows.map((row, index) =>
        createElement("article", {
          key: index,
          dangerouslySetInnerHTML: { __html: row },
        }),
      ),
    );
  },
  Pressable: (props: PressProps) => {
    state.presses.push(props);
    return createElement(
      "button",
      {
        type: "button",
        "data-label": props.accessibilityLabel,
        "data-expanded": props.accessibilityState?.expanded,
        "data-disabled": props.disabled,
        "data-hitslop": props.hitSlop ? "yes" : undefined,
      },
      props.children,
    );
  },
  Keyboard: { dismiss() {} },
  StyleSheet: { create: <T>(styles: T) => styles },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "fake-operation" }));
vi.mock("expo-router", () => ({ router: { push: state.push } }));
vi.mock("expo-sqlite/kv-store", () => {
  const map = new Map<string, string>();
  return {
    default: {
      getItemSync: (key: string) => map.get(key) ?? null,
      setItemSync: (key: string, value: string) => map.set(key, value),
      removeItemSync: (key: string) => map.delete(key),
    },
  };
});
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    threads: { list: vi.fn(), get: vi.fn(), search: vi.fn() },
    messages: { create: vi.fn() },
  },
  errorMessage: (cause: unknown) => String(cause),
}));
vi.mock("../apps/native/src/lib/attachments", () => ({
  shareAttachment: vi.fn(),
}));
vi.mock("../apps/native/src/lib/chat-read", () => ({
  useChatRead: () => ({ error: null, retry() {} }),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: Record<string, string>) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("../apps/native/src/components/AttachmentField", () => ({
  AttachmentField: () => null,
}));
vi.mock("../apps/native/src/components/ModalSheet", () => ({
  ModalSheet: () => null,
}));
vi.mock("../apps/native/src/components/ChatOptionsSheet", () => ({
  ChatOptionsSheet: () => null,
}));
vi.mock("../apps/native/src/components/SafetySheet", async () => {
  const { createElement: h } = await import("react");
  return {
    SafetySheet: (props: SheetProps) => {
      state.sheet = props;
      return h("aside", { "data-visible": props.visible }, props.target.name);
    },
  };
});

const { ThreadChat } = await vi.importActual<{
  ThreadChat: ComponentType<Record<string, unknown>>;
}>("../apps/native/src/components/ThreadChat");
const { rememberReportedMessage, clearReportedMessages } = await import(
  "../apps/native/src/lib/reported-messages"
);

const { api } = await import("../apps/native/src/lib/api");

const NOW = "2026-11-04T00:00:00Z";
function message(
  id: string,
  authorId: string,
  extra: Partial<ThreadMessage> = {},
): ThreadMessage {
  return {
    id,
    projectId: "p1",
    authorId,
    body: `本文-${id}`,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    taskId: null,
    mentions: [],
    threadRootId: id,
    replyCount: 0,
    lastReplyAt: null,
    ...extra,
  } as ThreadMessage;
}
function file(targetId: string): Attachment {
  return {
    id: `f-${targetId}`,
    projectId: "p1",
    name: `資料-${targetId}.pdf`,
    mime: "application/pdf",
    size: 1,
    createdAt: NOW,
    targetType: "message",
    targetId,
  };
}
function page(
  messages: ThreadMessage[],
  attachments: Attachment[] = [],
): ChatPage {
  return { messages, attachments, nextBefore: null };
}
let blockedUserIds: string[] | undefined;
let serverTime = NOW;
function snapshot() {
  return {
    serverTime,
    user: { id: "me" },
    people: [
      { id: "u2", projectId: "p1", name: "花子", email: "h@example.com" },
      { id: "u3", projectId: "p1", name: "太郎", email: "t@example.com" },
    ],
    tasks: [],
    ...(blockedUserIds ? { blockedUserIds } : {}),
  } as unknown as Snapshot;
}
let editable = true;
function render() {
  let html = "";
  // A state change during render re-renders at once, as React does.
  for (let pass = 0; pass < 5; pass++) {
    state.slotIndex = 0;
    state.hookIndex = 0;
    state.dirty = false;
    state.presses = [];
    html = renderToStaticMarkup(
      createElement(ThreadChat, {
        snapshot: snapshot(),
        project: { id: "p1", name: "確認用" },
        enabled: true,
        editable,
        channelDraft: { body: "", mentions: [], files: [] },
        onChannelDraft() {},
        pendingMessages: { current: {} },
        onRequestHandled() {},
        onRefresh: state.refresh,
        onBack() {},
        onBusy() {},
      }),
    );
    const queue = state.pendingEffects;
    state.pendingEffects = [];
    for (const effect of queue) effect();
    if (!state.dirty && !queue.length) break;
  }
  return html;
}
function rowOf(id: string) {
  const row = state.rows.find((html) =>
    html.includes(`data-testid="chat-message-${id}"`),
  );
  if (!row) throw new Error(`no row: ${id}`);
  return row;
}
function text(html: string) {
  return html.replace(/<[^>]*>/g, "");
}
function press(match: string | RegExp, nth = 0) {
  const found = state.presses.filter((props) => {
    const content = text(
      renderToStaticMarkup(createElement(host, {}, props.children)),
    );
    return typeof match === "string"
      ? content.includes(match) || props.accessibilityLabel === match
      : match.test(content);
  })[nth];
  if (!found?.onPress) throw new Error(`no button: ${String(match)}`);
  found.onPress();
  return render();
}
function seed({
  feed,
  thread,
  result,
}: {
  feed?: ChatPage;
  thread?: ChatThreadPage;
  result?: ChatPage;
}) {
  state.slots[0] = feed ?? null;
  state.slots[1] = thread ?? null;
  state.slots[2] = thread ? thread.root.id : null;
  state.slots[13] = result
    ? { ...result, query: "本文", revision: NOW, truncated: false }
    : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.slots = [];
  state.live = false;
  state.hooks = [];
  state.effects = [];
  state.pendingEffects = [];
  state.sheet = null;
  serverTime = NOW;
  state.refresh.mockReset().mockResolvedValue(true);
  clearReportedMessages("me");
  blockedUserIds = undefined;
  editable = true;
});

describe("native chat folding", () => {
  it("folds a blocked author's post and attachment until opened", () => {
    blockedUserIds = ["u2"];
    seed({ feed: page([message("m1", "u2")], [file("m1")]) });
    render();
    const closed = rowOf("m1");
    expect(closed).toContain("ブロック中のユーザーの投稿");
    expect(closed).toContain("表示する");
    expect(closed).toContain('data-expanded="false"');
    expect(closed).not.toContain("本文-m1");
    expect(closed).not.toContain("📎");
    expect(closed).toContain("花子");

    render();
    press("ブロック中のユーザーの投稿");
    const opened = rowOf("m1");
    expect(opened).toContain("本文-m1");
    expect(opened).toContain("📎 資料-m1.pdf");
    expect(opened).toContain('data-expanded="true"');

    press("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).not.toContain("本文-m1");
    expect(rowOf("m1")).not.toContain("📎");
  });

  it("folds a reported post with its own label", () => {
    rememberReportedMessage("me", "m1");
    seed({ feed: page([message("m1", "u2"), message("m2", "u2")]) });
    render();
    expect(rowOf("m1")).toContain("通報した投稿");
    expect(rowOf("m1")).not.toContain("本文-m1");
    expect(rowOf("m2")).toContain("本文-m2");
    expect(rowOf("m2")).not.toContain("通報した投稿");
  });

  it("never folds your own or a deleted post", () => {
    blockedUserIds = ["u2", "me"];
    seed({
      feed: page([
        message("m1", "me"),
        message("m2", "u2", { deletedAt: NOW } as Partial<ThreadMessage>),
      ]),
    });
    render();
    expect(rowOf("m1")).toContain("本文-m1");
    expect(rowOf("m2")).toContain("このメッセージは削除されました。");
    expect(rowOf("m2")).not.toContain("ブロック中のユーザーの投稿");
  });

  it("still offers the thread while folded, but not the task button", () => {
    blockedUserIds = ["u2"];
    seed({ feed: page([message("m1", "u2")]) });
    render();
    expect(rowOf("m1")).toContain("スレッドで返信");
    expect(rowOf("m1")).not.toContain("タスクにする");
    press("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).toContain("タスクにする");
  });

  it("folds the thread root, replies and search results alike", () => {
    blockedUserIds = ["u2"];
    const root = message("m1", "u2");
    const reply = message("m2", "u3", { threadRootId: "m1" });
    const blockedReply = message("m3", "u2", { threadRootId: "m1" });
    seed({
      thread: {
        root,
        messages: [reply, blockedReply],
        attachments: [file("m1"), file("m3")],
        nextBefore: null,
      },
    });
    render();
    expect(rowOf("m1")).toContain("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).not.toContain("本文-m1");
    expect(rowOf("m1")).not.toContain("📎");
    expect(rowOf("m2")).toContain("本文-m2");
    expect(rowOf("m3")).toContain("ブロック中のユーザーの投稿");
    expect(rowOf("m3")).not.toContain("📎");

    state.slots = [];
    seed({
      feed: page([message("m1", "u2")]),
      result: page([message("m1", "u2")], [file("m1")]),
    });
    render();
    expect(rowOf("m1")).toContain("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).not.toContain("本文-m1");
    expect(rowOf("m1")).not.toContain("📎");
  });

  it("keeps an opened post open across a list rebuild", () => {
    blockedUserIds = ["u2"];
    seed({ feed: page([message("m1", "u2")]) });
    render();
    press("ブロック中のユーザーの投稿");
    // The FlatList recycles rows: a fresh render keeps the open state.
    render();
    expect(rowOf("m1")).toContain("本文-m1");
  });

  it("re-folds an opened post once its label changes", () => {
    rememberReportedMessage("me", "m1");
    seed({ feed: page([message("m1", "u2")]) });
    render();
    press("通報した投稿");
    expect(rowOf("m1")).toContain("本文-m1");
    blockedUserIds = ["u2"];
    render();
    expect(rowOf("m1")).toContain("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).not.toContain("本文-m1");
  });

  it("re-folds an opened blocked-author post once it is reported", () => {
    blockedUserIds = ["u2"];
    seed({ feed: page([message("m1", "u2")], [file("m1")]) });
    render();
    press("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).toContain("本文-m1");
    rememberReportedMessage("me", "m1");
    render();
    expect(rowOf("m1")).toContain("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).toContain("表示する");
    expect(rowOf("m1")).not.toContain("本文-m1");
    expect(rowOf("m1")).not.toContain("📎");
  });

  it("does not fold when the snapshot has no blockedUserIds", () => {
    seed({ feed: page([message("m1", "u2")], [file("m1")]) });
    render();
    expect(rowOf("m1")).toContain("本文-m1");
    expect(rowOf("m1")).toContain("📎");
    expect(rowOf("m1")).not.toContain("表示する");
  });

  it("can open a folded post while offline", () => {
    editable = false;
    blockedUserIds = ["u2"];
    seed({ feed: page([message("m1", "u2")]) });
    render();
    press("ブロック中のユーザーの投稿");
    expect(rowOf("m1")).toContain("本文-m1");
  });
});

describe("native chat report entry", () => {
  const LABEL = "このメッセージの通報・ブロック";
  it("offers it only on someone else's live post", () => {
    seed({
      feed: page([
        message("m1", "u2"),
        message("m2", "me"),
        message("m3", "u2", { deletedAt: NOW } as Partial<ThreadMessage>),
      ]),
    });
    render();
    expect(rowOf("m1")).toContain(`data-label="${LABEL}"`);
    expect(rowOf("m1")).toContain('data-hitslop="yes"');
    expect(rowOf("m2")).not.toContain(LABEL);
    expect(rowOf("m3")).not.toContain(LABEL);
  });

  it("keeps it on a folded post and opens the sheet for that author", () => {
    blockedUserIds = ["u2"];
    seed({ feed: page([message("m1", "u2")]) });
    render();
    expect(rowOf("m1")).toContain(`data-label="${LABEL}"`);
    expect(state.sheet).toBeNull();
    press(LABEL);
    expect(state.sheet?.visible).toBe(true);
    expect(state.sheet?.target).toEqual({
      userId: "u2",
      name: "花子",
      messageId: "m1",
    });
  });

  it("offers it for a former member's post with the name 元メンバー", () => {
    seed({ feed: page([message("m1", "gone")]) });
    render();
    expect(rowOf("m1")).toContain(`data-label="${LABEL}"`);
    press(LABEL);
    expect(state.sheet?.target).toEqual({
      userId: "gone",
      name: "元メンバー",
      messageId: "m1",
    });
  });

  it("does not offer it for a post without an author", () => {
    seed({ feed: page([message("m1", "")]) });
    render();
    expect(rowOf("m1")).not.toContain(LABEL);
  });

  it("keeps the draft target after closing and switches on another post", () => {
    seed({ feed: page([message("m1", "u2"), message("m2", "u3")]) });
    render();
    press(LABEL, 0);
    state.sheet?.onClose();
    render();
    expect(state.sheet?.visible).toBe(false);
    expect(state.sheet?.target.messageId).toBe("m1");
    press(LABEL, 1);
    expect(state.sheet?.visible).toBe(true);
    expect(state.sheet?.target.messageId).toBe("m2");
  });

  it("refuses sending offline but still opens the sheet", () => {
    editable = false;
    seed({ feed: page([message("m1", "u2")]) });
    render();
    press(LABEL);
    expect(state.sheet?.visible).toBe(true);
    expect(state.sheet?.disabled).toBe(true);
  });

  it("shows the outcome text on the chat screen until the next action", () => {
    seed({ feed: page([message("m1", "u2")]) });
    render();
    press(LABEL);
    state.sheet?.onDone("通報を受け付けました。できるだけ早く確認します。");
    const html = render();
    expect(html).toContain("通報を受け付けました。できるだけ早く確認します。");
    expect(html).toContain('data-live="polite"');
    expect(press(LABEL)).not.toContain("通報を受け付けました");
  });

  it.each([
    ["refresh and load", true],
    ["load after a successful refresh", false],
  ])(
    "shows no error when %s fail after a change",
    async (_name, refreshFails) => {
      if (refreshFails)
        state.refresh.mockRejectedValue(new Error("refresh-down"));
      vi.mocked(api.threads.list).mockRejectedValue(new Error("list-down"));
      seed({ feed: page([message("m1", "u2")]) });
      render();
      press(LABEL);
      state.sheet?.onChanged();
      await vi.waitFor(() => expect(api.threads.list).toHaveBeenCalled());
      // Let the rejected reload settle before looking at the screen.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const html = render();
      expect(html).not.toContain("down");
      expect(html).not.toContain("再読み込み");
      expect(html).not.toContain("最新の同期に失敗しました");
    },
  );

  describe("when the snapshot changes during or outside the safety reload", () => {
    const LATER = "2026-11-04T00:05:00Z";
    async function settle() {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    async function openLive() {
      state.live = true;
      vi.mocked(api.threads.list).mockResolvedValue(
        page([message("m1", "u2")]),
      );
      render();
      await settle();
      render();
      press(LABEL);
      vi.mocked(api.threads.list).mockReset();
      vi.mocked(api.threads.list).mockRejectedValue(new Error("list-down"));
    }

    it("stays quiet when a refresh moves serverTime during the safety reload", async () => {
      await openLive();
      let beforeReload = "";
      state.refresh.mockImplementation(async () => {
        serverTime = LATER;
        render();
        // The sync's own load fails here, before the safety reload's load
        // starts (it would clear the error and hide the difference).
        await settle();
        beforeReload = render();
        return true;
      });
      state.sheet?.onChanged();
      await vi.waitFor(() =>
        expect(vi.mocked(api.threads.list).mock.calls.length).toBeGreaterThan(
          1,
        ),
      );
      await settle();
      expect(beforeReload).not.toContain("list-down");
      const html = render();
      expect(html).not.toContain("list-down");
      expect(html).not.toContain("最新の同期に失敗しました");
    });

    it("still shows a failing sync after the safety reload has finished", async () => {
      await openLive();
      state.sheet?.onChanged();
      await vi.waitFor(() => expect(api.threads.list).toHaveBeenCalled());
      await settle();
      expect(render()).not.toContain("list-down");
      serverTime = LATER;
      render();
      await settle();
      expect(render()).toContain("list-down");
    });

    it("shows a failing sync that no safety action triggered", async () => {
      await openLive();
      serverTime = LATER;
      render();
      await settle();
      expect(render()).toContain("list-down");
    });
  });
});
