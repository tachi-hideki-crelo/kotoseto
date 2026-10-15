import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Attachment,
  ChatPage,
  Message,
  Project,
  Snapshot,
  ThreadMessage,
} from "@taskroom/shared";
import { ArrowLeft, MessageSquare, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useChatRead } from "../lib/chat-read";
import { useOperation } from "../lib/workspace";
import { ChatComposer, type ChatDraft, emptyChatDraft } from "./ChatComposer";
import { ChatMessage } from "./ChatMessage";
import { Button, Modal } from "./common";

function merge(pages: ChatPage[]) {
  const messages = new Map<string, ThreadMessage>(),
    attachments = new Map<string, Attachment>();
  for (const page of [...pages].reverse()) {
    for (const item of page.messages) messages.set(item.id, item);
    for (const item of page.attachments)
      attachments.set(`${item.id}:${item.targetId}`, item);
  }
  return {
    messages: [...messages.values()].sort(
      (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0),
    ),
    attachments: [...attachments.values()],
  };
}
export default function Chat({
  snapshot,
  project,
  disabled,
  onRefresh,
  onConvert,
  onTask,
  requestedMessage,
  onRequestHandled,
}: {
  snapshot: Snapshot;
  project: Project;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  onConvert: (message: Message) => void;
  onTask: (id: string) => void;
  requestedMessage?: { projectId: string; messageId: string } | null;
  onRequestHandled?: () => void;
}) {
  const client = useQueryClient();
  const editOperation = useOperation();
  const [threadId, setThreadId] = useState<string | null>(null);
  const [focusedMessageId, setFocusedMessageId] = useState<string | null>(null);
  const [threadBusy, setThreadBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, ChatDraft>>({});
  const [editing, setEditing] = useState<ThreadMessage | null>(null),
    [editBody, setEditBody] = useState(""),
    [editingBusy, setEditingBusy] = useState(false);
  const [searchText, setSearchText] = useState(""),
    [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<{
    query: string;
    messages: ThreadMessage[];
    attachments: Attachment[];
    truncated: boolean;
  } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null),
    threadHeading = useRef<HTMLHeadingElement>(null),
    threadMessages = useRef<HTMLDivElement>(null);
  const feed = useInfiniteQuery({
    queryKey: ["chat-threads", snapshot.user.id, project.id],
    queryFn: async ({ pageParam, signal }) => ({
      ...(await api.threads.list(
        {
          projectId: project.id,
          ...(pageParam ? { before: pageParam } : {}),
        },
        { signal },
      )),
      observedRevision: snapshot.serverTime,
    }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    enabled: !disabled,
    retry: false,
  });
  const thread = useInfiniteQuery({
    queryKey: ["chat-thread", snapshot.user.id, project.id, threadId],
    queryFn: async ({ pageParam, signal }) => ({
      ...(await api.threads.get(
        {
          projectId: project.id,
          messageId: threadId ?? "",
          ...(pageParam ? { before: pageParam } : {}),
        },
        { signal },
      )),
      observedRevision: snapshot.serverTime,
    }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    enabled: !disabled && Boolean(threadId),
    retry: false,
  });
  // Read-on-open is project-wide, but only acknowledge after the chat loaded.
  const loadedRevision = threadId
    ? thread.data?.pages[0]?.observedRevision
    : feed.data?.pages[0]?.observedRevision;
  const activeQuery = threadId ? thread : feed;
  useEffect(() => {
    // Invalidation can reuse the very first pending request. Once it finishes,
    // fetch again if its snapshot revision is already behind the workspace.
    if (
      !disabled &&
      loadedRevision &&
      loadedRevision !== snapshot.serverTime &&
      activeQuery.isSuccess &&
      !activeQuery.isFetching
    )
      void activeQuery.refetch();
  }, [
    disabled,
    loadedRevision,
    snapshot.serverTime,
    activeQuery.isSuccess,
    activeQuery.isFetching,
    activeQuery.refetch,
  ]);
  const { readError, retryRead, recent } = useChatRead(
    snapshot,
    project.id,
    !disabled &&
      loadedRevision === snapshot.serverTime &&
      (!searchResult || Boolean(threadId)),
  );
  useEffect(() => {
    void client.invalidateQueries({
      queryKey: ["chat-threads", snapshot.user.id, project.id],
    });
    void client.invalidateQueries({
      queryKey: ["chat-thread", snapshot.user.id, project.id],
    });
  }, [client, snapshot.serverTime, snapshot.user.id, project.id]);
  useEffect(() => {
    if (requestedMessage?.projectId === project.id) {
      setThreadId(requestedMessage.messageId);
      setFocusedMessageId(requestedMessage.messageId);
      onRequestHandled?.();
    }
  }, [requestedMessage, project.id, onRequestHandled]);
  useEffect(() => {
    if (threadId) threadHeading.current?.focus({ preventScroll: true });
  }, [threadId]);
  const main = merge(feed.data?.pages ?? []),
    replies = merge(thread.data?.pages ?? []);
  const root = thread.data?.pages[0]?.root;
  const shown = searchResult ?? main;
  const focusedMessageLoaded = Boolean(
    focusedMessageId &&
      (root?.id === focusedMessageId ||
        replies.messages.some((message) => message.id === focusedMessageId)),
  );
  useEffect(() => {
    if (disabled || !focusedMessageId || !threadId) return;
    if (focusedMessageLoaded) {
      const frame = requestAnimationFrame(() => {
        document
          .getElementById(`thread-message-${focusedMessageId}`)
          ?.scrollIntoView({ block: "nearest" });
        setFocusedMessageId(null);
      });
      return () => cancelAnimationFrame(frame);
    }
    if (thread.hasNextPage && !thread.isFetching && !thread.isError)
      void thread.fetchNextPage();
  }, [
    disabled,
    focusedMessageId,
    focusedMessageLoaded,
    threadId,
    thread.hasNextPage,
    thread.isFetching,
    thread.isError,
    thread.fetchNextPage,
  ]);
  function updateDraft(key: string, update: Partial<ChatDraft>) {
    setDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyChatDraft), ...update },
    }));
  }
  function openThread(id: string, button: HTMLButtonElement) {
    trigger.current = button;
    setThreadId(id);
    setFocusedMessageId(id);
  }
  function closeThread() {
    if (threadBusy) return;
    setThreadId(null);
    setFocusedMessageId(null);
    trigger.current?.focus({ preventScroll: true });
  }
  async function refreshChat() {
    const results = await Promise.allSettled([
      onRefresh(),
      client.invalidateQueries({
        queryKey: ["chat-threads", snapshot.user.id, project.id],
      }),
      client.invalidateQueries({
        queryKey: ["chat-thread", snapshot.user.id, project.id],
      }),
    ]);
    if (results.some((result) => result.status === "rejected"))
      toast.error(
        "投稿は保存されましたが、最新の表示を取得できませんでした。再読み込みしてください。",
      );
  }
  async function search(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || searching || searchText.trim().length < 2) return;
    setSearching(true);
    try {
      setSearchResult({
        query: searchText.trim(),
        ...(await api.threads.search({
          projectId: project.id,
          query: searchText.trim(),
        })),
      });
    } catch (cause) {
      toast.error(errorMessage(cause));
    } finally {
      setSearching(false);
    }
  }
  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing || editingBusy) return;
    setEditingBusy(true);
    try {
      const input = {
        id: editing.id,
        version: editing.version,
        body: editBody,
      };
      await api.messages.edit({ ...input, operationId: editOperation(input) });
      setEditing(null);
      setSearchResult(null);
      await refreshChat();
    } catch (cause) {
      toast.error(errorMessage(cause));
    } finally {
      setEditingBusy(false);
    }
  }
  function row(
    message: ThreadMessage,
    attachments: Attachment[],
    inThread = false,
  ) {
    return (
      <ChatMessage
        key={message.id}
        message={message}
        snapshot={snapshot}
        project={project}
        attachments={attachments}
        disabled={disabled || threadBusy || editingBusy}
        inThread={inThread}
        onThread={openThread}
        onEdit={(item) => {
          setEditing(item);
          setEditBody(item.body);
        }}
        onConvert={onConvert}
        onTask={onTask}
      />
    );
  }
  return (
    <div
      className={`chat-layout threaded-chat ${threadId ? "has-thread" : ""}`}
    >
      <div className="chat-main">
        <div className="chat-intro">
          <MessageSquare size={22} style={{ color: project.color }} />
          <h2>{project.name}のチャット</h2>
          <p>
            メッセージごとにスレッドで会話できます。添付は投稿から7日間保存します。
          </p>
        </div>
        <form className="chat-search" onSubmit={(e) => void search(e)}>
          <label className="sr-only" htmlFor="chat-search-input">
            チャットの本文を検索
          </label>
          <input
            id="chat-search-input"
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="チャットの本文を検索（2文字以上）"
            minLength={2}
            maxLength={100}
            disabled={disabled || searching}
          />
          <Button
            type="submit"
            disabled={disabled || searching || searchText.trim().length < 2}
          >
            <Search size={14} />
            {searching ? "検索中…" : "検索"}
          </Button>
        </form>
        {searchResult && (
          <div className="chat-search-summary" role="status">
            <span>
              「{searchResult.query}」の結果 {searchResult.messages.length}件
              {searchResult.truncated && "（新しい順に50件まで表示）"}
            </span>
            <button type="button" onClick={() => setSearchResult(null)}>
              会話に戻る
            </button>
          </div>
        )}
        {(feed.isError || recent.isError) && (
          <p className="form-error" role="alert">
            最新のメッセージを読み込めませんでした。
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                void feed.refetch();
                void recent.refetch();
              }}
            >
              再読み込み
            </button>
          </p>
        )}
        {readError && (
          <p className="form-error" role="alert">
            既読状態を保存できませんでした。{errorMessage(readError)}
            <button type="button" onClick={retryRead} disabled={disabled}>
              再試行
            </button>
          </p>
        )}
        <div
          className="chat-messages"
          role="log"
          aria-label="プロジェクトのメッセージ"
        >
          {feed.isPending && !disabled && (
            <p role="status">メッセージを読み込んでいます…</p>
          )}
          {!searchResult && feed.hasNextPage && (
            <button
              type="button"
              className="load-older"
              onClick={() => void feed.fetchNextPage()}
              disabled={feed.isFetchingNextPage || disabled}
            >
              {feed.isFetchingNextPage
                ? "読み込み中…"
                : "以前のメッセージを表示"}
            </button>
          )}
          {feed.isFetchNextPageError && (
            <p role="alert" className="form-error">
              以前のメッセージを読み込めませんでした。もう一度お試しください。
            </p>
          )}
          {shown.messages.length === 0 && !feed.isPending && (
            <p className="chat-search-empty">
              {searchResult
                ? "一致する投稿はありません。"
                : "まだメッセージはありません。新しい会話を始めましょう。"}
            </p>
          )}
          {shown.messages.map((message) => row(message, shown.attachments))}
        </div>
        <ChatComposer
          snapshot={snapshot}
          project={project}
          disabled={disabled}
          draft={drafts.channel ?? emptyChatDraft}
          onDraft={(update) => updateDraft("channel", update)}
          onPosted={async () => {
            setSearchResult(null);
            await refreshChat();
          }}
        />
      </div>
      {threadId && (
        <aside className="chat-thread-panel" aria-label="スレッド">
          <div className="chat-thread-header">
            <h3 ref={threadHeading} tabIndex={-1}>
              <MessageSquare size={17} />
              スレッド
            </h3>
            <button
              type="button"
              className="icon-button"
              aria-label="スレッドを閉じる"
              onClick={closeThread}
              disabled={threadBusy}
            >
              <X size={18} />
            </button>
          </div>
          <button
            type="button"
            className="thread-back"
            onClick={closeThread}
            disabled={threadBusy}
          >
            <ArrowLeft size={15} />
            チャットに戻る
          </button>
          {thread.isPending && <p role="status">スレッドを読み込んでいます…</p>}
          {thread.isError && (
            <p className="form-error" role="alert">
              スレッドを読み込めませんでした。{errorMessage(thread.error)}
              <button
                type="button"
                disabled={disabled}
                onClick={() => void thread.refetch()}
              >
                再読み込み
              </button>
            </p>
          )}
          {root && (
            <>
              <div ref={threadMessages} className="chat-thread-messages">
                {row(root, replies.attachments, true)}
                <div className="thread-reply-divider">
                  {root.replyCount}件の返信
                </div>
                {focusedMessageId &&
                  !focusedMessageLoaded &&
                  thread.isFetching && (
                    <p role="status">選択した返信を読み込んでいます…</p>
                  )}
                {thread.hasNextPage && (
                  <button
                    type="button"
                    className="load-older"
                    disabled={thread.isFetchingNextPage || disabled}
                    onClick={() => void thread.fetchNextPage()}
                  >
                    {thread.isFetchingNextPage
                      ? "読み込み中…"
                      : "以前の返信を表示"}
                  </button>
                )}
                {thread.isFetchNextPageError && (
                  <p role="alert" className="form-error">
                    以前の返信を読み込めませんでした。もう一度お試しください。
                  </p>
                )}
                {replies.messages.map((message) =>
                  row(message, replies.attachments, true),
                )}
                {root.replyCount === 0 && (
                  <p className="chat-search-empty">
                    このメッセージへの返信を書きましょう。
                  </p>
                )}
              </div>
              <ChatComposer
                key={root.id}
                snapshot={snapshot}
                project={project}
                rootId={root.id}
                disabled={disabled}
                draft={drafts[root.id] ?? emptyChatDraft}
                onDraft={(update) => updateDraft(root.id, update)}
                onPosted={async () => {
                  await refreshChat();
                  requestAnimationFrame(() => {
                    const list = threadMessages.current;
                    if (list) list.scrollTop = list.scrollHeight;
                  });
                }}
                onBusy={setThreadBusy}
              />
            </>
          )}
        </aside>
      )}
      {editing && (
        <Modal
          title="メッセージを編集"
          onClose={() => {
            if (!editingBusy) setEditing(null);
          }}
        >
          <form
            className="modal-body stack-form"
            onSubmit={(e) => void saveEdit(e)}
          >
            <label className="sr-only" htmlFor="edit-message">
              メッセージの内容
            </label>
            <textarea
              id="edit-message"
              rows={5}
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              required
              maxLength={10000}
              disabled={editingBusy}
            />
            <p className="form-hint">
              この投稿から作成済みのタスクには反映されません。
            </p>
            <Button
              type="submit"
              className="primary-button"
              disabled={editingBusy}
            >
              変更を保存
            </Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
