import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Attachment,
  ChatPage,
  Message,
  Project,
  Snapshot,
  ThreadMessage,
} from "@taskroom/shared";
import { ArrowLeft, MessageSquare, Search, Users, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useChatRead } from "../lib/chat-read";
import { useOperation } from "../lib/workspace";
import { type ChatDraft, emptyChatDraft } from "./ChatComposer";
import { ChatComposerSheet } from "./ChatComposerSheet";
import { ChatMessage } from "./ChatMessage";
import { ChatProjectSelect } from "./ChatProjectSelect";
import { Avatar, Button, Modal } from "./common";

type ScrollState = {
  initialized: boolean;
  following: boolean;
  lastId?: string;
  older?: {
    height: number;
    top: number;
    firstId?: string;
    anchor?: { id: string; top: number };
  };
};
const newScrollState = (): ScrollState => ({
  initialized: false,
  following: true,
});

function visibleAnchor(element: HTMLDivElement) {
  const bounds = element.getBoundingClientRect();
  for (const message of element.querySelectorAll<HTMLElement>(
    ".chat-message[id]",
  )) {
    const rect = message.getBoundingClientRect();
    if (rect.bottom > bounds.top && rect.top < bounds.bottom)
      return { id: message.id, top: rect.top - bounds.top };
  }
}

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
  onSelectProject,
  requestedMessage,
  onRequestHandled,
}: {
  snapshot: Snapshot;
  project: Project;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  onConvert: (message: Message) => void;
  onTask: (id: string) => void;
  onSelectProject: (id: string) => void;
  requestedMessage?: { projectId: string; messageId: string } | null;
  onRequestHandled?: () => void;
}) {
  const client = useQueryClient();
  const editOperation = useOperation();
  const deleteOperation = useOperation();
  const [deleting, setDeleting] = useState<ThreadMessage | null>(null),
    [deletingBusy, setDeletingBusy] = useState(false),
    [deleteError, setDeleteError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false),
    [membersOpen, setMembersOpen] = useState(false);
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
    revision: string;
    messages: ThreadMessage[];
    attachments: Attachment[];
    truncated: boolean;
  } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null),
    threadHeading = useRef<HTMLHeadingElement>(null),
    threadMessages = useRef<HTMLDivElement>(null);
  const mainMessages = useRef<HTMLDivElement>(null),
    resetSearchScroll = useRef(false),
    mainScroll = useRef<ScrollState>(newScrollState()),
    threadScroll = useRef<ScrollState>(newScrollState());
  const people = snapshot.people.filter(
    (person) => person.projectId === project.id,
  );
  const resultQuery = searchResult?.query,
    resultRevision = searchResult?.revision;
  useEffect(() => {
    if (disabled || !resultQuery || resultRevision === snapshot.serverTime)
      return;
    const controller = new AbortController();
    void api.threads
      .search(
        { projectId: project.id, query: resultQuery },
        { signal: controller.signal },
      )
      .then((result) => {
        if (!controller.signal.aborted)
          setSearchResult((current) =>
            current?.query === resultQuery &&
            current.revision === resultRevision
              ? { ...result, query: resultQuery, revision: snapshot.serverTime }
              : current,
          );
      })
      .catch((cause) => {
        if (!controller.signal.aborted) toast.error(errorMessage(cause));
      });
    return () => controller.abort();
  }, [disabled, project.id, resultQuery, resultRevision, snapshot.serverTime]);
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
  const feedRevision = feed.data?.pages[0]?.observedRevision,
    threadRevision = thread.data?.pages[0]?.observedRevision;
  useEffect(() => {
    // Both lists remain visible on desktop. Catch each one up independently
    // after invalidation reused a pending first-page or pagination request.
    if (
      !disabled &&
      feedRevision &&
      feedRevision !== snapshot.serverTime &&
      feed.isSuccess &&
      !feed.isFetching
    )
      void feed.refetch({ cancelRefetch: false });
  }, [
    disabled,
    feedRevision,
    snapshot.serverTime,
    feed.isSuccess,
    feed.isFetching,
    feed.refetch,
  ]);
  useEffect(() => {
    if (
      !disabled &&
      threadId &&
      threadRevision &&
      threadRevision !== snapshot.serverTime &&
      thread.isSuccess &&
      !thread.isFetching
    )
      void thread.refetch({ cancelRefetch: false });
  }, [
    disabled,
    threadId,
    threadRevision,
    snapshot.serverTime,
    thread.isSuccess,
    thread.isFetching,
    thread.refetch,
  ]);
  // Read-on-open is project-wide, but only acknowledge after the chat loaded.
  const loadedRevision = threadId ? threadRevision : feedRevision;
  const { readError, retryRead, recent } = useChatRead(
    snapshot,
    project.id,
    !disabled &&
      loadedRevision === snapshot.serverTime &&
      (!searchResult || Boolean(threadId)),
  );
  useEffect(() => {
    // Keep an older-page request in flight; the revision check catches up
    // after it completes without discarding the page the reader just loaded.
    void client.invalidateQueries(
      { queryKey: ["chat-threads", snapshot.user.id, project.id] },
      { cancelRefetch: false },
    );
    void client.invalidateQueries(
      { queryKey: ["chat-thread", snapshot.user.id, project.id] },
      { cancelRefetch: false },
    );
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
  const main = useMemo(() => merge(feed.data?.pages ?? []), [feed.data]),
    replies = useMemo(() => merge(thread.data?.pages ?? []), [thread.data]);
  const root = thread.data?.pages[0]?.root;
  const shown = searchResult ?? main;
  const focusedMessageLoaded = Boolean(
    focusedMessageId &&
      (root?.id === focusedMessageId ||
        replies.messages.some((message) => message.id === focusedMessageId)),
  );
  useLayoutEffect(() => {
    if (searchResult) {
      mainScroll.current.initialized = false;
      if (resetSearchScroll.current && mainMessages.current) {
        mainMessages.current.scrollTop = 0;
        mainScroll.current.older = undefined;
        resetSearchScroll.current = false;
      }
    }
    function position(
      element: HTMLDivElement | null,
      state: ScrollState,
      messages: ThreadMessage[],
      ready: boolean,
    ) {
      if (!element || !ready) return;
      const lastId = messages.at(-1)?.id;
      if (state.older && state.older.firstId !== messages[0]?.id) {
        const anchor = state.older.anchor;
        const message = anchor
          ? element.querySelector<HTMLElement>(`#${CSS.escape(anchor.id)}`)
          : null;
        if (message && anchor)
          element.scrollTop +=
            message.getBoundingClientRect().top -
            element.getBoundingClientRect().top -
            anchor.top;
        else
          element.scrollTop =
            state.older.top + element.scrollHeight - state.older.height;
        state.older = undefined;
      } else if (
        !state.initialized ||
        (state.following && lastId !== state.lastId)
      ) {
        element.scrollTop = element.scrollHeight;
      }
      state.initialized = true;
      state.lastId = lastId;
    }
    position(
      mainMessages.current,
      mainScroll.current,
      main.messages,
      feed.isSuccess && !searchResult,
    );
    if (!focusedMessageId)
      position(
        threadMessages.current,
        threadScroll.current,
        replies.messages,
        Boolean(root),
      );
  }, [
    feed.data,
    feed.isSuccess,
    searchResult,
    thread.data,
    focusedMessageId,
    main.messages,
    replies.messages,
    root,
  ]);
  function observeScroll(element: HTMLDivElement, state: ScrollState) {
    if (state.older) {
      state.older.top = element.scrollTop;
      state.older.anchor = visibleAnchor(element);
    }
    state.following =
      element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const state =
          target === mainMessages.current
            ? mainScroll.current
            : threadScroll.current;
        if (
          state.following &&
          target.clientHeight &&
          (target === mainMessages.current ? !searchResult : !focusedMessageId)
        )
          target.scrollTop = target.scrollHeight;
      }
    });
    if (mainMessages.current) observer.observe(mainMessages.current);
    if (threadMessages.current) observer.observe(threadMessages.current);
    return () => observer.disconnect();
  }, [threadId, root, searchResult, focusedMessageId]);
  function loadOlder(inThread = false) {
    const element = inThread ? threadMessages.current : mainMessages.current;
    const state = inThread ? threadScroll.current : mainScroll.current;
    if (element)
      state.older = {
        height: element.scrollHeight,
        top: element.scrollTop,
        firstId: (inThread ? replies.messages : main.messages)[0]?.id,
        anchor: visibleAnchor(element),
      };
    void (inThread ? thread : feed).fetchNextPage().then((result) => {
      if (result.isError) state.older = undefined;
    });
  }
  useEffect(() => {
    if (disabled || !focusedMessageId || !threadId) return;
    if (focusedMessageLoaded) {
      threadScroll.current.initialized = true;
      threadScroll.current.following = false;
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
    threadScroll.current = newScrollState();
    const message = shown.messages.find((item) => item.id === id);
    setFocusedMessageId(message?.threadRootId !== id ? id : null);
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
      client.invalidateQueries(
        { queryKey: ["chat-threads", snapshot.user.id, project.id] },
        { cancelRefetch: false },
      ),
      client.invalidateQueries(
        { queryKey: ["chat-thread", snapshot.user.id, project.id] },
        { cancelRefetch: false },
      ),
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
      const result = await api.threads.search({
        projectId: project.id,
        query: searchText.trim(),
      });
      resetSearchScroll.current = true;
      setSearchResult({
        query: searchText.trim(),
        revision: snapshot.serverTime,
        ...result,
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
  async function removeMessage() {
    if (!deleting || deletingBusy || disabled) return;
    setDeletingBusy(true);
    setDeleteError("");
    try {
      const input = { id: deleting.id, version: deleting.version };
      await api.messages.delete({
        ...input,
        operationId: deleteOperation(input),
      });
      setDeleting(null);
      setSearchResult(null);
      await refreshChat();
    } catch (cause) {
      setDeleteError(errorMessage(cause));
    } finally {
      setDeletingBusy(false);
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
        disabled={disabled || threadBusy || editingBusy || deletingBusy}
        inThread={inThread}
        onThread={openThread}
        onEdit={(item) => {
          setEditing(item);
          setEditBody(item.body);
        }}
        onDelete={(message) => {
          setDeleteError("");
          setDeleting(message);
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
        <div className="chat-intro chat-channel-header">
          <div className="chat-channel-title">
            <MessageSquare size={22} style={{ color: project.color }} />
            <ChatProjectSelect
              snapshot={snapshot}
              project={project}
              onSelect={onSelectProject}
            />
          </div>
          <div className="chat-channel-actions">
            <button
              type="button"
              className="icon-button"
              aria-label="チャットを検索"
              aria-expanded={searchOpen}
              onClick={() => setSearchOpen(!searchOpen)}
            >
              <Search size={19} />
            </button>
            <button
              type="button"
              className="chat-members-button"
              aria-label={`メンバー ${people.length}人を確認`}
              onClick={() => setMembersOpen(true)}
            >
              <Users size={19} />
              <span>{people.length}</span>
            </button>
          </div>
        </div>
        {searchOpen && (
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
        )}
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
          ref={mainMessages}
          className="chat-messages"
          onScroll={(event) =>
            observeScroll(event.currentTarget, mainScroll.current)
          }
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
              onClick={() => loadOlder()}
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
        <ChatComposerSheet
          snapshot={snapshot}
          project={project}
          disabled={disabled}
          draft={drafts.channel ?? emptyChatDraft}
          onDraft={(update) => updateDraft("channel", update)}
          onPosted={async () => {
            setSearchResult(null);
            mainScroll.current.following = true;
            mainScroll.current.initialized = false;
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
              <div
                ref={threadMessages}
                className="chat-thread-messages"
                onScroll={(event) =>
                  observeScroll(event.currentTarget, threadScroll.current)
                }
              >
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
                    onClick={() => loadOlder(true)}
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
              <ChatComposerSheet
                key={root.id}
                snapshot={snapshot}
                project={project}
                rootId={root.id}
                disabled={disabled}
                draft={drafts[root.id] ?? emptyChatDraft}
                onDraft={(update) => updateDraft(root.id, update)}
                onPosted={async () => {
                  threadScroll.current.following = true;
                  threadScroll.current.initialized = false;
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
      {membersOpen && (
        <Modal
          title="プロジェクトのメンバー"
          onClose={() => setMembersOpen(false)}
        >
          <div className="modal-body chat-member-list">
            {people.map((person) => (
              <div key={person.id} className="chat-member-row">
                <Avatar person={person} />
                <span>{person.name}</span>
                {person.role === "admin" && <small>管理者</small>}
              </div>
            ))}
          </div>
        </Modal>
      )}
      {deleting && (
        <Modal
          title="メッセージを削除"
          onClose={() => {
            if (!deletingBusy) setDeleting(null);
          }}
        >
          <div className="modal-body stack-form">
            <p>
              このメッセージを削除しますか？削除した本文は元に戻せません。返信と作成済みのタスクは残ります。
            </p>
            {deleteError && (
              <p className="form-error" role="alert">
                {deleteError}
              </p>
            )}
            <div className="form-actions">
              <Button
                variant="outline"
                disabled={deletingBusy}
                onClick={() => setDeleting(null)}
              >
                キャンセル
              </Button>
              <Button
                className="danger-button"
                disabled={disabled || deletingBusy}
                onClick={() => void removeMessage()}
              >
                {deletingBusy ? "削除中…" : "削除する"}
              </Button>
            </div>
          </div>
        </Modal>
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
