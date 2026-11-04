import type { ChatPage, ChatThreadPage, ThreadMessage } from "@taskroom/shared";
import {
  type ComponentType,
  createElement,
  type ReactNode,
  type RefObject,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

type HostProps = { children?: ReactNode };
type ActionProps = HostProps & {
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
};
type InputProps = HostProps & {
  accessibilityLabel?: string;
  onChangeText?: (body: string) => void;
};
const state = vi.hoisted(() => ({
  stateIndex: 0,
  feed: null as ChatPage | null,
  thread: null as ChatThreadPage | null,
  searchResult: null as
    | (ChatPage & { query: string; revision: string; truncated: boolean })
    | null,
  listProps: null as Record<string, unknown> | null,
  messageRows: [] as string[],
  composerInput: null as InputProps | null,
  send: null as ActionProps | null,
  sendError: "",
  readError: null as string | null,
  html: "",
  createMessage: vi.fn(),
  scrollToEnd: vi.fn(),
  retry: null as ActionProps | null,
  refresh: vi.fn(async () => true),
  readRetry: vi.fn(),
  list: vi.fn(async () => ({
    messages: [],
    attachments: [],
    nextBefore: null,
  })),
  errorMessage: vi.fn((cause: unknown) => String(cause)),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T>(initial: T) => {
      const index = state.stateIndex++;
      const value =
        index === 0 && state.feed
          ? state.feed
          : index === 1 && state.thread
            ? state.thread
            : index === 2 && state.thread
              ? state.thread.root.id
              : index === 8 && state.sendError
                ? state.sendError
                : index === 13 && state.searchResult
                  ? state.searchResult
                  : initial;
      const [saved, setSaved] = actual.useState(value as T);
      return [
        saved,
        index === 8
          ? (next: T) => {
              state.sendError = String(next);
              setSaved(next);
            }
          : setSaved,
      ];
    },
  };
});
const host = ({ children }: HostProps) => createElement("div", {}, children);
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: host,
  Text: ({ children, style }: HostProps & { style?: unknown }) => {
    const color = Object.assign(
      {},
      ...(Array.isArray(style) ? style : [style]),
    ).color;
    return createElement("span", { "data-color": color }, children);
  },
  ScrollView: host,
  TextInput: (props: InputProps) => {
    if (props.accessibilityLabel === "メッセージ") state.composerInput = props;
    return createElement("div", { "data-input": true }, props.children);
  },
  ActivityIndicator: () => null,
  FlatList: (props: {
    ListHeaderComponent?: ReactNode;
    ref: RefObject<unknown>;
    data: ThreadMessage[];
    renderItem: (item: { item: ThreadMessage; index: number }) => ReactNode;
  }) => {
    state.listProps = props as unknown as Record<string, unknown>;
    props.ref.current = { scrollToEnd: state.scrollToEnd };
    state.messageRows = props.data.map((item, index) =>
      renderToStaticMarkup(props.renderItem({ item, index })),
    );
    return createElement("section", {}, props.ListHeaderComponent);
  },
  Pressable: (props: ActionProps) => {
    if (props.accessibilityLabel === "送信") state.send = props;
    if (
      renderToStaticMarkup(createElement(host, {}, props.children)).includes(
        "再読み込み",
      )
    )
      state.retry = props;
    return createElement(host, {}, props.children);
  },
  Keyboard: { dismiss() {} },
  StyleSheet: { create: <T>(styles: T) => styles },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "fake-operation" }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    threads: { list: state.list },
    messages: { create: state.createMessage },
  },
  errorMessage: state.errorMessage,
}));
vi.mock("../apps/native/src/lib/attachments", () => ({}));
vi.mock("../apps/native/src/lib/chat-read", () => ({
  useChatRead: () => ({ error: state.readError, retry: state.readRetry }),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: Record<string, string>) => unknown) => {
    const colors = { mentionForeground: "#2563eb" };
    return { colors, styles: create(colors) };
  },
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: { getItemSync: () => null, setItemSync() {}, removeItemSync() {} },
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
const { ThreadChat } = await vi.importActual<{
  ThreadChat: ComponentType<Record<string, unknown>>;
}>("../apps/native/src/components/ThreadChat");
beforeEach(() => {
  vi.clearAllMocks();
  state.retry = null;
  state.stateIndex = 0;
  state.feed = null;
  state.thread = null;
  state.searchResult = null;
  state.listProps = null;
  state.messageRows = [];
  state.composerInput = null;
  state.send = null;
  state.sendError = "";
  state.readError = null;
  state.html = "";
  state.refresh.mockResolvedValue(true);
});
function render(overrides: Record<string, unknown> = {}) {
  const onChannelDraft = vi.fn();
  const html = renderToStaticMarkup(
    createElement(ThreadChat, {
      snapshot: {
        serverTime: "2026-10-17T00:00:00Z",
        user: { id: "fake-user" },
        people: [],
        tasks: [],
      },
      project: { id: "fake-project", name: "確認用" },
      enabled: true,
      editable: false,
      channelDraft: { body: "送信前の下書き", mentions: [], files: [] },
      onChannelDraft,
      pendingMessages: { current: {} },
      onRequestHandled() {},
      onRefresh: state.refresh,
      onBack() {},
      onBusy() {},
      connectionError: "同期に失敗しました",
      ...overrides,
    }),
  );
  state.html = html;
  if (overrides.connectionError !== null)
    expect(html).toContain("同期に失敗しました");
  if (state.sendError || state.readError || overrides.connectionError !== null)
    expect(state.retry?.disabled).toBe(false);
  return onChannelDraft;
}

it.each(["send", "read", "connection"] as const)(
  "keeps %s failure feedback and retry outside an overflowing history",
  async (kind) => {
    state.feed = {
      messages: Array.from({ length: 80 }, (_, index) => ({
        id: `history-${index}`,
        projectId: "fake-project",
        authorId: "fake-user",
        body: `長い会話 ${index}`,
        version: 1,
        createdAt: "2026-10-17T00:00:00Z",
        updatedAt: "2026-10-17T00:00:00Z",
        taskId: null,
        mentions: [],
        threadRootId: `history-${index}`,
        replyCount: 0,
        lastReplyAt: null,
      })),
      attachments: [],
      nextBefore: null,
    };
    if (kind === "read") state.readError = "既読の保存に失敗しました";
    const props = {
      editable: true,
      connectionError: kind === "connection" ? "同期に失敗しました" : null,
    };
    let onDraft = render(props);
    if (kind === "send") {
      state.createMessage.mockRejectedValueOnce(
        new Error("送信に失敗しました"),
      );
      expect(state.send?.disabled).toBe(false);
      state.send?.onPress();
      await vi.waitFor(() =>
        expect(state.sendError).toContain("送信に失敗しました"),
      );
      expect(onDraft).not.toHaveBeenCalled();
      state.stateIndex = 0;
      onDraft = render(props);
    }
    const error =
      kind === "send"
        ? "送信に失敗しました"
        : kind === "read"
          ? "既読の保存に失敗しました"
          : "同期に失敗しました";
    const header = renderToStaticMarkup(
      createElement(
        host,
        {},
        state.listProps?.ListHeaderComponent as ReactNode,
      ),
    );
    expect(state.messageRows).toHaveLength(80);
    expect(state.html).toContain(error);
    expect(header).not.toContain(error);
    expect(header).not.toContain("再読み込み");
    expect(state.html.indexOf(error)).toBeLessThan(
      state.html.indexOf("<section"),
    );
    expect(state.retry?.disabled).toBe(false);
    expect(onDraft).not.toHaveBeenCalled();
  },
);
it("retries the workspace snapshot as well as messages when a conversation loses editing access", async () => {
  const onChannelDraft = render();
  state.retry?.onPress();
  await vi.waitFor(() => {
    expect(state.refresh).toHaveBeenCalledOnce();
    expect(state.list).toHaveBeenCalledOnce();
    expect(state.readRetry).toHaveBeenCalledOnce();
  });
  expect(onChannelDraft).not.toHaveBeenCalled();
});
it("handles a failed snapshot retry and allows another attempt without changing the draft", async () => {
  state.refresh.mockRejectedValueOnce(new Error("Temporary snapshot failure"));
  const onChannelDraft = render();
  state.retry?.onPress();
  await vi.waitFor(() =>
    expect(state.errorMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Temporary snapshot failure" }),
    ),
  );
  state.retry?.onPress();
  await vi.waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(2));
  expect(state.list).toHaveBeenCalledTimes(2);
  expect(state.readRetry).toHaveBeenCalledTimes(2);
  expect(onChannelDraft).not.toHaveBeenCalled();
});

it("colors selected mentions in the native input before sending and removes color for edited or departed recipients", () => {
  function draft(
    body: string,
    people = [{ id: "person", name: "佐藤 美咲", projectId: "fake-project" }],
  ) {
    state.stateIndex = 0;
    return renderToStaticMarkup(
      createElement(ThreadChat, {
        snapshot: {
          serverTime: "2026-10-17T00:00:00Z",
          user: { id: "fake-user" },
          people,
          tasks: [],
        },
        project: { id: "fake-project", name: "確認用" },
        enabled: true,
        editable: true,
        channelDraft: {
          body,
          mentions: [{ id: "person", token: "@佐藤 美咲" }],
          files: [],
        },
        onChannelDraft() {},
        pendingMessages: { current: {} },
        onRequestHandled() {},
        onRefresh: state.refresh,
        onBack() {},
        onBusy() {},
      }),
    );
  }
  expect(draft("確認を @佐藤 美咲 お願いします\n次の行")).toContain(
    '<span data-color="#2563eb">@佐藤 美咲</span>',
  );
  expect(draft("確認を @佐藤 美 お願いします")).not.toContain(
    'data-color="#2563eb"',
  );
  expect(draft("確認を @佐藤 美咲 お願いします", [])).not.toContain(
    'data-color="#2563eb"',
  );
});

it("positions a loaded native conversation at the latest message and stops following after the reader scrolls up", () => {
  state.feed = {
    messages: [
      {
        id: "latest",
        projectId: "fake-project",
        authorId: "fake-user",
        body: "最新の会話",
        version: 1,
        createdAt: "2026-10-17T00:00:00Z",
        updatedAt: "2026-10-17T00:00:00Z",
        taskId: null,
        mentions: [],
        threadRootId: "latest",
        replyCount: 0,
        lastReplyAt: null,
      },
    ],
    attachments: [],
    nextBefore: null,
  };
  render();
  const list = state.listProps as unknown as {
    onContentSizeChange: () => void;
    onScrollBeginDrag: () => void;
    onScroll: (event: {
      nativeEvent: {
        contentSize: { height: number };
        contentOffset: { y: number };
        layoutMeasurement: { height: number };
      };
    }) => void;
  };
  list.onContentSizeChange();
  expect(state.scrollToEnd).toHaveBeenCalledWith({ animated: false });
  state.scrollToEnd.mockClear();
  list.onScrollBeginDrag();
  list.onScroll({
    nativeEvent: {
      contentSize: { height: 2000 },
      contentOffset: { y: 400 },
      layoutMeasurement: { height: 700 },
    },
  });
  list.onContentSizeChange();
  expect(state.scrollToEnd).not.toHaveBeenCalled();
  list.onScroll({
    nativeEvent: {
      contentSize: { height: 2000 },
      contentOffset: { y: 1300 },
      layoutMeasurement: { height: 700 },
    },
  });
  list.onContentSizeChange();
  expect(state.scrollToEnd).toHaveBeenCalledWith({ animated: false });
});

it.each([false, true])(
  "follows a thread opened from native search without following the search results themselves (thread=%s)",
  (inThread) => {
    const root: ThreadMessage = {
      id: "search-root",
      projectId: "fake-project",
      authorId: "fake-user",
      body: "検索した親投稿",
      version: 1,
      createdAt: "2026-10-17T00:00:00Z",
      updatedAt: "2026-10-17T00:00:00Z",
      taskId: null,
      mentions: [],
      threadRootId: "search-root",
      replyCount: 1,
      lastReplyAt: "2026-10-17T00:01:00Z",
    };
    state.searchResult = {
      query: "親投稿",
      revision: "2026-10-17T00:00:00Z",
      messages: [root],
      attachments: [],
      nextBefore: null,
      truncated: false,
    };
    if (inThread)
      state.thread = {
        root,
        messages: [{ ...root, id: "reply", body: "最新の返信", replyCount: 0 }],
        attachments: [],
        nextBefore: null,
      };
    render();
    const list = state.listProps as unknown as {
      onContentSizeChange: () => void;
      onScrollBeginDrag: () => void;
      onScroll: (event: {
        nativeEvent: {
          contentSize: { height: number };
          contentOffset: { y: number };
          layoutMeasurement: { height: number };
        };
      }) => void;
    };
    list.onContentSizeChange();
    expect(state.scrollToEnd).toHaveBeenCalledTimes(inThread ? 1 : 0);
    if (inThread) {
      expect(state.messageRows).toHaveLength(2);
      state.scrollToEnd.mockClear();
      list.onScrollBeginDrag();
      list.onScroll({
        nativeEvent: {
          contentSize: { height: 2000 },
          contentOffset: { y: 300 },
          layoutMeasurement: { height: 700 },
        },
      });
      list.onContentSizeChange();
      expect(state.scrollToEnd).not.toHaveBeenCalled();
      list.onScroll({
        nativeEvent: {
          contentSize: { height: 2000 },
          contentOffset: { y: 1300 },
          layoutMeasurement: { height: 700 },
        },
      });
      list.onContentSizeChange();
      expect(state.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    }
  },
);

it.each(["admin", "member"])(
  "shows native edit/delete actions only for the author when signed in as %s",
  (role) => {
    const message: ThreadMessage = {
      id: "own",
      projectId: "fake-project",
      authorId: "fake-user",
      body: "本人の投稿",
      version: 1,
      createdAt: "2026-10-17T00:00:00Z",
      updatedAt: "2026-10-17T00:00:00Z",
      taskId: null,
      mentions: [],
      threadRootId: "own",
      replyCount: 0,
      lastReplyAt: null,
    };
    state.feed = {
      messages: [
        message,
        {
          ...message,
          id: "other",
          authorId: "another-user",
          threadRootId: "other",
        },
        {
          ...message,
          id: "reply",
          authorId: "another-user",
          threadRootId: "own",
        },
        { ...message, id: "deleted", deletedAt: "2026-10-17T00:01:00Z" },
      ],
      attachments: [],
      nextBefore: null,
    };
    renderToStaticMarkup(
      createElement(ThreadChat, {
        snapshot: {
          serverTime: "2026-10-17T00:00:00Z",
          user: { id: "fake-user" },
          people: [],
          tasks: [],
        },
        project: { id: "fake-project", name: "確認用", role },
        enabled: true,
        editable: true,
        channelDraft: { body: "", mentions: [], files: [] },
        onChannelDraft() {},
        pendingMessages: { current: {} },
        onRequestHandled() {},
        onRefresh: state.refresh,
        onBack() {},
        onBusy() {},
      }),
    );
    expect(state.messageRows).toHaveLength(4);
    for (const action of ["編集", "削除"]) {
      expect(state.messageRows[0]).toContain(`>${action}</span>`);
      for (const row of state.messageRows.slice(1))
        expect(row).not.toContain(`>${action}</span>`);
    }
  },
);

it.each(["name-end", "separator", "normal-text", "unconfirmed"])(
  "handles native Backspace at %s through the TextInput change callback",
  (kind) => {
    const mention = { id: "person", token: "@佐藤 美咲" };
    const body =
      kind === "name-end"
        ? mention.token
        : `${mention.token} ${kind === "normal-text" ? "本文" : ""}`;
    const onChannelDraft = vi.fn();
    renderToStaticMarkup(
      createElement(ThreadChat, {
        snapshot: {
          serverTime: "2026-10-17T00:00:00Z",
          user: { id: "fake-user" },
          people: [
            { id: "person", name: "佐藤 美咲", projectId: "fake-project" },
          ],
          tasks: [],
        },
        project: { id: "fake-project", name: "確認用" },
        enabled: true,
        editable: true,
        channelDraft: {
          body,
          mentions: kind === "unconfirmed" ? [] : [mention],
          files: [],
        },
        onChannelDraft,
        pendingMessages: { current: {} },
        onRequestHandled() {},
        onRefresh: state.refresh,
        onBack() {},
        onBusy() {},
      }),
    );
    expect(state.composerInput?.onChangeText).toBeTypeOf("function");
    state.composerInput?.onChangeText?.(body.slice(0, -1));
    expect(onChannelDraft).toHaveBeenCalledExactlyOnceWith(
      kind === "name-end" || kind === "separator"
        ? { body: "", mentions: [] }
        : { body: body.slice(0, -1) },
    );
  },
);
