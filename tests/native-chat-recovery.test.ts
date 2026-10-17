import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

type HostProps = { children?: ReactNode };
type ActionProps = HostProps & { disabled?: boolean; onPress: () => void };
const state = vi.hoisted(() => ({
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
const host = ({ children }: HostProps) => createElement("div", {}, children);
vi.mock("react-native", () => ({
  View: host,
  Text: host,
  ScrollView: host,
  TextInput: () => null,
  ActivityIndicator: () => null,
  FlatList: ({ ListHeaderComponent }: { ListHeaderComponent?: ReactNode }) =>
    createElement("section", {}, ListHeaderComponent),
  Pressable: (props: ActionProps) => {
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
  api: { threads: { list: state.list } },
  errorMessage: state.errorMessage,
}));
vi.mock("../apps/native/src/lib/attachments", () => ({}));
vi.mock("../apps/native/src/lib/chat-read", () => ({
  useChatRead: () => ({ error: null, retry: state.readRetry }),
}));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: () => ({ colors: {}, styles: {} }),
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
  state.refresh.mockResolvedValue(true);
});
function render() {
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
    }),
  );
  expect(html).toContain("同期に失敗しました");
  expect(state.retry?.disabled).toBe(false);
  return onChannelDraft;
}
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
