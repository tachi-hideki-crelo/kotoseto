import type {
  Attachment,
  ChatPage,
  ChatThreadPage,
  Project,
  Snapshot,
  ThreadMessage,
} from "@taskroom/shared";
import {
  ATTACHMENT_RETENTION_MS,
  insertMention,
  type MentionAnchor,
  mentionCandidates,
  mentionDeletionFromChange,
  mentionedIds,
  mentionQuery,
  mentionSegments,
  messageFoldLabel,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api, errorMessage } from "../lib/api";
import { shareAttachment, type UploadedFile } from "../lib/attachments";
import { useChatRead } from "../lib/chat-read";
import { chatEndOffset, shouldPinChatTop } from "../lib/chat-scroll";
import { ipadContentWidth } from "../lib/ipad-layout";
import { mentionToken } from "../lib/mentions";
import { operationFor, type PendingOperation } from "../lib/operation";
import { useReportedMessageIds } from "../lib/reported-messages";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { AttachmentField } from "./AttachmentField";
import { Avatar } from "./Avatar";
import { ChatOptionsSheet } from "./ChatOptionsSheet";
import { ModalSheet } from "./ModalSheet";
import { SafetySheet, type SafetyTarget } from "./SafetySheet";

export interface NativeChatDraft {
  body: string;
  mentions: { id: string; token: string }[];
  files: UploadedFile[];
}
export const emptyNativeChatDraft: NativeChatDraft = {
  body: "",
  mentions: [],
  files: [],
};
function combine(
  previous: ChatPage | null,
  next: ChatPage & { root?: ThreadMessage },
): ChatPage {
  const refreshedIds = new Set([
    ...next.messages.map((message) => message.id),
    ...(next.root ? [next.root.id] : []),
  ]);
  const messages = new Map<string, ThreadMessage>(),
    files = new Map<string, Attachment>();
  for (const m of [...(previous?.messages ?? []), ...next.messages])
    messages.set(m.id, m);
  for (const f of [
    ...(previous?.attachments ?? []).filter(
      (file) => !refreshedIds.has(file.targetId),
    ),
    ...next.attachments,
  ])
    files.set(`${f.id}:${f.targetId}`, f);
  return {
    messages: [...messages.values()].sort(
      (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0),
    ),
    attachments: [...files.values()],
    nextBefore: next.nextBefore,
  };
}
export function ThreadChat({
  snapshot,
  project,
  enabled,
  editable,
  channelDraft,
  onChannelDraft,
  pendingMessages,
  requestedMessage,
  onRequestHandled,
  onRefresh,
  onBack,
  onBusy,
  keyboardVisible = false,
  connectionError,
}: {
  snapshot: Snapshot;
  project: Project;
  enabled: boolean;
  editable: boolean;
  channelDraft: NativeChatDraft;
  onChannelDraft: (update: Partial<NativeChatDraft>) => void;
  pendingMessages: RefObject<Record<string, PendingOperation>>;
  requestedMessage?: { projectId: string; messageId: string } | null;
  onRequestHandled: () => void;
  onRefresh: () => Promise<boolean>;
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  keyboardVisible?: boolean;
  connectionError?: string | null;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const [feed, setFeed] = useState<ChatPage | null>(null),
    [thread, setThread] = useState<ChatThreadPage | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null),
    [drafts, setDrafts] = useState<Record<string, NativeChatDraft>>({});
  const [loadedRevision, setLoadedRevision] = useState<{
    id: string | null;
    revision: string;
  } | null>(null);
  const [loading, setLoading] = useState(false),
    [sending, setSending] = useState(false),
    [uploading, setUploading] = useState(false),
    [error, setError] = useState("");
  const [search, setSearch] = useState(""),
    [optionsVisible, setOptionsVisible] = useState(false),
    [attachmentsVisible, setAttachmentsVisible] = useState(false),
    [searching, setSearching] = useState(false),
    [result, setResult] = useState<{
      query: string;
      revision: string;
      messages: ThreadMessage[];
      attachments: Attachment[];
      truncated: boolean;
    } | null>(null);
  const [editing, setEditing] = useState<ThreadMessage | null>(null),
    [editBody, setEditBody] = useState("");
  const [deleting, setDeleting] = useState<ThreadMessage | null>(null);
  // 畳んだ投稿を開いた記録。FlatList の行は作り直されるので、行ではなくここに持つ。
  // キーは `${ラベル}:${通報済みか}:${投稿の ID}` で、通報・ブロックすると畳み直す。
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // 通報・ブロックのシートは画面に 1 つ。閉じても target は残し、書きかけを守る。
  const [safety, setSafety] = useState<{
    target: SafetyTarget;
    open: boolean;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reportedIds = useReportedMessageIds(snapshot.user.id);
  const reported = useMemo(() => new Set(reportedIds), [reportedIds]);
  const [selection, setSelection] = useState({ start: 0, end: 0 }),
    [mentionFocused, setMentionFocused] = useState(false);
  const pendingCursor = useRef<number | null>(null);
  const committedMention = useRef<MentionAnchor | null>(null);
  const request = useRef<AbortController | null>(null),
    deferredRefresh = useRef<{ id: string | null } | null>(null),
    replayLoad = useRef<((id: string | null) => Promise<void>) | null>(null),
    olderRequest = useRef<{
      id: string | null;
      controller: AbortController;
    } | null>(null),
    searchRequest = useRef<AbortController | null>(null),
    syncedRevision = useRef(snapshot.serverTime),
    // 通報・ブロックのあとの再読み込みの間は、同期による読み込みも失敗を出さない。
    quietSync = useRef(false),
    refresh = useRef(onRefresh),
    target = useRef(threadId);
  const list = useRef<FlatList<ThreadMessage>>(null),
    composerScroll = useRef<ScrollViewInstance>(null),
    composer = useRef<TextInputInstance>(null),
    currentThread = useRef(thread),
    currentFeed = useRef(feed),
    scrollTarget = useRef<string | null>(null),
    scrollAfterSend = useRef(false),
    initialScroll = useRef(true),
    listHeight = useRef(0),
    followingLatest = useRef(true),
    scrollFailures = useRef(0),
    displayedMessages = useRef<ThreadMessage[]>([]),
    scrollRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [availableHeight, setAvailableHeight] = useState(0),
    [suggestionsHeight, setSuggestionsHeight] = useState(0);
  const compactInputHeight = Math.max(
    44,
    Math.min(110, availableHeight * 0.35),
  );
  function revealComposer() {
    if (keyboardVisible || composer.current?.isFocused())
      requestAnimationFrame(() =>
        composerScroll.current?.scrollToEnd({ animated: false }),
      );
  }
  const currentRevision = useRef(snapshot.serverTime);
  currentRevision.current = snapshot.serverTime;
  currentThread.current = thread;
  currentFeed.current = feed;
  refresh.current = onRefresh;
  target.current = threadId;
  // Preserve the existing project-wide read-on-open behavior for thread replies.
  const chat = useChatRead(
    snapshot,
    project.id,
    enabled &&
      loadedRevision?.id === threadId &&
      loadedRevision.revision === snapshot.serverTime &&
      (!result || Boolean(threadId)),
    onRefresh,
  );
  const load = useCallback(
    async (
      id: string | null,
      before?: number,
      quiet = false,
    ): Promise<void> => {
      if (!enabled) return;
      // Background synchronization must not cancel a requested older page.
      if (
        !before &&
        olderRequest.current?.id === id &&
        !olderRequest.current.controller.signal.aborted
      ) {
        deferredRefresh.current = { id };
        return;
      }
      deferredRefresh.current = null;
      request.current?.abort();
      const controller = new AbortController();
      olderRequest.current = before ? { id, controller } : null;
      const revision = currentRevision.current;
      request.current = controller;
      setLoading(true);
      setError("");
      try {
        const readPage = (
          cursor?: number,
        ): Promise<ChatPage | ChatThreadPage> =>
          id
            ? api.threads.get(
                {
                  projectId: project.id,
                  messageId: id,
                  ...(cursor ? { before: cursor } : {}),
                },
                { signal: controller.signal },
              )
            : api.threads.list(
                {
                  projectId: project.id,
                  ...(cursor ? { before: cursor } : {}),
                },
                { signal: controller.signal },
              );
        const page = await readPage(before);
        const root = "root" in page ? page.root : undefined;
        const previous = root
          ? currentThread.current?.root.id === root.id
            ? currentThread.current
            : null
          : currentFeed.current;
        let loaded = before ? combine(previous, page) : page;
        // Refresh every retained page so older edits, attachments and reply counts
        // stay current. If recent pages no longer overlap, restart from the newest.
        const overlapping =
          !page.nextBefore ||
          page.messages.some(
            (message) => message.id === previous?.messages.at(-1)?.id,
          );
        const through = overlapping
          ? previous?.messages[0]?.sequence
          : undefined;
        const wanted =
          root && id !== root.id && scrollTarget.current === id ? id : null;
        while (
          !before &&
          loaded.nextBefore &&
          !controller.signal.aborted &&
          ((wanted &&
            !loaded.messages.some((message) => message.id === wanted)) ||
            (through && (loaded.messages[0]?.sequence ?? 0) > through))
        ) {
          const older = await readPage(loaded.nextBefore);
          loaded = combine(loaded, older);
        }
        if (!controller.signal.aborted) {
          if (root) {
            setThread({ ...loaded, root });
            setFeed((previous) =>
              previous
                ? {
                    ...previous,
                    messages: previous.messages.map((message) =>
                      message.id === root.id ? root : message,
                    ),
                  }
                : null,
            );
          } else setFeed(loaded);
        }
        if (!controller.signal.aborted && !before)
          setLoadedRevision({ id, revision });
      } catch (cause) {
        // quiet: a reload after a saved report/block must not show an error.
        if (!controller.signal.aborted && !quiet) setError(errorMessage(cause));
      } finally {
        if (olderRequest.current?.controller === controller)
          olderRequest.current = null;
        if (!controller.signal.aborted) setLoading(false);
        const queued = deferredRefresh.current as { id: string | null } | null;
        if (!controller.signal.aborted && queued?.id === id) {
          deferredRefresh.current = null;
          void replayLoad.current?.(id);
        }
      }
    },
    [enabled, project.id],
  );
  replayLoad.current = load;
  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    void load(threadId);
    return () => request.current?.abort();
  }, [load, threadId, enabled]);
  useEffect(() => {
    if (syncedRevision.current === snapshot.serverTime) return;
    syncedRevision.current = snapshot.serverTime;
    void load(threadId, undefined, quietSync.current);
  }, [load, threadId, snapshot.serverTime]);
  useEffect(() => () => searchRequest.current?.abort(), []);
  const resultQuery = result?.query,
    resultRevision = result?.revision;
  useEffect(() => {
    if (!enabled || !resultQuery || resultRevision === snapshot.serverTime)
      return;
    const controller = new AbortController();
    void api.threads
      .search(
        { projectId: project.id, query: resultQuery },
        { signal: controller.signal },
      )
      .then((page) => {
        if (!controller.signal.aborted)
          setResult((current) =>
            current?.query === resultQuery &&
            current.revision === resultRevision
              ? { ...page, query: resultQuery, revision: snapshot.serverTime }
              : current,
          );
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      });
    return () => controller.abort();
  }, [enabled, project.id, resultQuery, resultRevision, snapshot.serverTime]);
  useEffect(
    () => () => {
      if (scrollRetry.current) clearTimeout(scrollRetry.current);
    },
    [],
  );
  useEffect(() => {
    if (requestedMessage?.projectId === project.id) {
      searchRequest.current?.abort();
      setSearching(false);
      setThread(null);
      scrollTarget.current = requestedMessage.messageId;
      scrollFailures.current = 0;
      if (threadId === requestedMessage.messageId) void load(threadId);
      else setThreadId(requestedMessage.messageId);
      onRequestHandled();
    }
  }, [requestedMessage, project.id, onRequestHandled, threadId, load]);
  useEffect(() => {
    onBusy(sending || uploading);
  }, [sending, uploading, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);
  const rootId = threadId ? thread?.root.id : undefined;
  const draft = rootId
    ? (drafts[rootId] ?? emptyNativeChatDraft)
    : channelDraft;
  const people = snapshot.people.filter((p) => p.projectId === project.id);
  const selectedTokens = new Set(
    draft.mentions
      .filter((mention) => people.some((person) => person.id === mention.id))
      .map((mention) => mention.token),
  );
  const draftSegments = mentionSegments(
    draft.body,
    [],
    draft.mentions.map((mention) => mention.token),
  );
  useLayoutEffect(() => {
    const mention = committedMention.current;
    if (
      mention &&
      draft.body.slice(mention.start, mention.start + mention.text.length) !==
        mention.text
    )
      committedMention.current = null;
    if (pendingCursor.current === null || !composer.current) return;
    const cursor = Math.min(pendingCursor.current, draft.body.length);
    pendingCursor.current = null;
    composer.current.focus();
    composer.current.setNativeProps({
      selection: { start: cursor, end: cursor },
    });
  }, [draft.body]);
  const query = mentionFocused
    ? mentionQuery(
        draft.body,
        selection.start,
        selection.end,
        committedMention.current,
      )
    : null;
  const candidates = query ? mentionCandidates(people, query.query) : [];
  const active = threadId ? thread : (result ?? feed);
  const nextBefore = (threadId ? thread : feed)?.nextBefore;
  const messages = threadId
    ? thread
      ? [thread.root, ...thread.messages]
      : []
    : (active?.messages ?? []);
  const attachments = active?.attachments ?? [];
  displayedMessages.current = messages;
  function update(update: Partial<NativeChatDraft>) {
    if (rootId)
      setDrafts((current) => ({
        ...current,
        [rootId]: { ...(current[rootId] ?? emptyNativeChatDraft), ...update },
      }));
    else onChannelDraft(update);
  }
  function selectMention(person: (typeof people)[number], typed = false) {
    const token = mentionToken(person, people);
    const range =
      typed && query
        ? query
        : { start: draft.body.length, end: draft.body.length };
    const next = insertMention(draft.body, token, range);
    if (next.body.length > 10000) return;
    pendingCursor.current = next.cursor;
    committedMention.current = next.mention;
    update({
      body: next.body,
      mentions: [
        ...draft.mentions.filter((m) => m.token !== token),
        { id: person.id, token },
      ],
    });
    setMentionFocused(false);
    setSelection({ start: next.cursor, end: next.cursor });
  }
  function openThread(id: string) {
    if (sending || uploading) return;
    setNotice(null);
    setMentionFocused(false);
    searchRequest.current?.abort();
    setSearching(false);
    setThread(null);
    setThreadId(id);
    const message = messages.find((item) => item.id === id);
    scrollTarget.current = message?.threadRootId !== id ? id : null;
    initialScroll.current = true;
    followingLatest.current = true;
    scrollFailures.current = 0;
    setError("");
  }
  const back = useCallback(() => {
    if (sending || uploading) return;
    setNotice(null);
    Keyboard.dismiss();
    searchRequest.current?.abort();
    setSearching(false);
    setMentionFocused(false);
    if (threadId) {
      setThreadId(null);
      setThread(null);
      scrollTarget.current = null;
      initialScroll.current = true;
      followingLatest.current = true;
    } else onBack();
  }, [sending, uploading, threadId, onBack]);
  useEffect(() => {
    if (!enabled) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => listener.remove();
  }, [enabled, back]);
  async function refreshAfterWrite() {
    const refreshed = await refresh.current().catch(() => false);
    await load(target.current);
    if (!refreshed)
      setError(
        "投稿は保存されましたが、最新の同期に失敗しました。再読み込みしてください。",
      );
  }
  // 通報とブロックは保存済み。再読み込みに失敗しても、次の同期で追いつくので
  // 「保存されました」のエラーは出さない。
  async function reloadAfterSafety() {
    quietSync.current = true;
    try {
      await refresh.current().catch(() => false);
      await load(target.current, undefined, true);
    } finally {
      quietSync.current = false;
    }
  }
  async function send() {
    if (
      !editable ||
      sending ||
      uploading ||
      (threadId && !rootId) ||
      (!draft.body.trim() && !draft.files.length)
    )
      return;
    setSending(true);
    setError("");
    setNotice(null);
    const key = `${project.id}:${rootId ?? "channel"}`;
    try {
      const input = {
        projectId: project.id,
        body: draft.body.trim(),
        mentions: mentionedIds(draft.body, people, draft.mentions),
        attachmentIds: draft.files.map((f) => f.id),
        ...(rootId ? { rootMessageId: rootId } : {}),
      };
      const operation = operationFor(
        pendingMessages.current[key] ?? null,
        input,
        Crypto.randomUUID,
      );
      pendingMessages.current[key] = operation;
      await api.messages.create({ ...input, operationId: operation.id });
      delete pendingMessages.current[key];
      update(emptyNativeChatDraft);
      committedMention.current = null;
      setMentionFocused(false);
      setResult(null);
      scrollAfterSend.current = true;
      initialScroll.current = true;
      followingLatest.current = true;
      await refreshAfterWrite();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSending(false);
    }
  }
  async function searchMessages() {
    if (!enabled || searching || search.trim().length < 2) return;
    const controller = new AbortController();
    searchRequest.current?.abort();
    searchRequest.current = controller;
    setSearching(true);
    setError("");
    const revision = currentRevision.current;
    try {
      const page = await api.threads.search(
        { projectId: project.id, query: search.trim() },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setResult({ ...page, query: search.trim(), revision });
        setThreadId(null);
        setThread(null);
        scrollTarget.current = null;
        setOptionsVisible(false);
        Keyboard.dismiss();
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (searchRequest.current === controller) setSearching(false);
    }
  }
  async function saveEdit() {
    if (!editing || sending || !editable || !editBody.trim()) return;
    setSending(true);
    setError("");
    setNotice(null);
    try {
      const input = {
        id: editing.id,
        version: editing.version,
        body: editBody,
      };
      const key = `${project.id}:edit:${editing.id}`;
      const operation = operationFor(
        pendingMessages.current[key] ?? null,
        input,
        Crypto.randomUUID,
      );
      pendingMessages.current[key] = operation;
      await api.messages.edit({ ...input, operationId: operation.id });
      delete pendingMessages.current[key];
      setEditing(null);
      setResult(null);
      await refreshAfterWrite();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSending(false);
    }
  }
  async function removeMessage() {
    if (!deleting || sending || uploading || !editable) return;
    setSending(true);
    setError("");
    setNotice(null);
    try {
      const input = { id: deleting.id, version: deleting.version };
      const key = `${project.id}:delete:${deleting.id}`;
      const operation = operationFor(
        pendingMessages.current[key] ?? null,
        input,
        Crypto.randomUUID,
      );
      pendingMessages.current[key] = operation;
      await api.messages.delete({ ...input, operationId: operation.id });
      delete pendingMessages.current[key];
      setDeleting(null);
      setResult(null);
      await refreshAfterWrite();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSending(false);
    }
  }
  function messageRow(message: ThreadMessage, index: number) {
    const person = people.find((p) => p.id === message.authorId),
      own = message.authorId === snapshot.user.id;
    const taskId =
      snapshot.tasks.find((task) => task.sourceMessageId === message.id)?.id ??
      message.taskId;
    const foldLabel = messageFoldLabel({
      own,
      deleted: !!message.deletedAt,
      blocked: !!snapshot.blockedUserIds?.includes(message.authorId),
      reported: reported.has(message.id),
    });
    // 通報すると、ブロック中の著者の開いた投稿も畳み直す（ラベルは変わらない）。
    const foldKey = `${foldLabel}:${reported.has(message.id)}:${message.id}`;
    const opened = !foldLabel || revealed.has(foldKey);
    const name = person?.name ?? "元メンバー";
    return (
      <View>
        <View
          style={[styles.message, own && styles.ownMessage]}
          testID={`chat-message-${message.id}`}
        >
          <Avatar person={person} size={32} />
          <View style={styles.messageContent}>
            <View style={styles.metaRow}>
              <Text style={styles.author}>{name}</Text>
              {own && <Text style={styles.meta}>自分</Text>}
              <Text style={styles.meta}>
                {new Date(message.createdAt).toLocaleString("ja-JP", {
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "Asia/Tokyo",
                })}
              </Text>
              {message.version > 1 && !message.deletedAt && (
                <Text style={styles.meta}>編集済み</Text>
              )}
            </View>
            {foldLabel && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: opened }}
                style={styles.foldButton}
                onPress={() =>
                  setRevealed((current) => {
                    const next = new Set(current);
                    if (!next.delete(foldKey)) next.add(foldKey);
                    return next;
                  })
                }
              >
                <Text style={styles.foldText}>
                  {`${foldLabel}　${opened ? "隠す" : "表示する"}`}
                </Text>
              </Pressable>
            )}
            {opened && (
              <>
                <Text
                  style={[
                    styles.body,
                    message.deletedAt && styles.deletedMessage,
                  ]}
                >
                  {message.deletedAt
                    ? "このメッセージは削除されました。"
                    : mentionSegments(
                        message.body,
                        people.filter((p) => message.mentions.includes(p.id)),
                      ).map((part) =>
                        part.mention ? (
                          <Text key={part.start} style={styles.messageMention}>
                            {part.text}
                          </Text>
                        ) : (
                          part.text
                        ),
                      )}
                </Text>
                {!message.deletedAt &&
                  attachments
                    .filter(
                      (file) =>
                        file.targetType === "message" &&
                        file.targetId === message.id &&
                        Date.parse(message.createdAt) >
                          Date.parse(snapshot.serverTime) -
                            ATTACHMENT_RETENTION_MS,
                    )
                    .map((file) => (
                      <Pressable
                        key={file.id}
                        accessibilityRole="button"
                        onPress={() =>
                          void shareAttachment(file).catch((cause) =>
                            setError(errorMessage(cause)),
                          )
                        }
                      >
                        <Text style={styles.action}>📎 {file.name}</Text>
                      </Pressable>
                    ))}
              </>
            )}
            <View style={styles.actions}>
              {!threadId && (
                <Pressable
                  accessibilityRole="button"
                  disabled={!enabled || sending || uploading}
                  onPress={() => openThread(message.id)}
                >
                  <Text style={styles.reply}>
                    {message.threadRootId !== message.id
                      ? "スレッドを開く"
                      : message.replyCount
                        ? `${message.replyCount}件の返信`
                        : "スレッドで返信"}
                  </Text>
                </Pressable>
              )}
              {!message.deletedAt && opened && (
                <Pressable
                  accessibilityRole="button"
                  disabled={!editable || sending || uploading}
                  onPress={() =>
                    router.push({
                      pathname: "/task/[id]",
                      params: taskId
                        ? { id: taskId }
                        : {
                            id: "new",
                            projectId: project.id,
                            sourceMessageId: message.id,
                          },
                    })
                  }
                >
                  <Text style={styles.action}>
                    {taskId ? "タスクを見る" : "タスクにする"}
                  </Text>
                </Pressable>
              )}
              {!message.deletedAt && own && (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!editable || sending || uploading}
                    onPress={() => {
                      setEditing(message);
                      setEditBody(message.body);
                    }}
                  >
                    <Text style={styles.action}>編集</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="メッセージを削除"
                    disabled={!editable || sending || uploading}
                    onPress={() => {
                      setError("");
                      setDeleting(message);
                    }}
                  >
                    <Text style={styles.deleteAction}>削除</Text>
                  </Pressable>
                </>
              )}
              {!message.deletedAt && !own && !!message.authorId && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="このメッセージの通報・ブロック"
                  hitSlop={8}
                  style={styles.moreButton}
                  onPress={() => {
                    setNotice(null);
                    setSafety({
                      target: {
                        userId: message.authorId,
                        name,
                        messageId: message.id,
                      },
                      open: true,
                    });
                  }}
                >
                  <Text style={styles.moreText}>…</Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>
        {threadId && index === 0 && (
          <Text style={styles.divider}>
            {thread?.root.replyCount ?? 0}件の返信
          </Text>
        )}
      </View>
    );
  }
  return (
    <View
      style={styles.container}
      onLayout={({ nativeEvent }) =>
        setAvailableHeight(nativeEvent.layout.height)
      }
    >
      <View style={styles.header} testID="chat-header">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            threadId ? "チャットに戻る" : "プロジェクト一覧に戻る"
          }
          disabled={sending || uploading}
          style={styles.backButton}
          onPress={back}
        >
          <Text style={styles.backArrow}>‹</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${project.name}のチャットメニュー`}
          accessibilityState={{ expanded: optionsVisible }}
          disabled={sending || uploading}
          style={styles.channelTitle}
          onPress={() => {
            Keyboard.dismiss();
            setOptionsVisible(true);
          }}
        >
          <Text
            numberOfLines={1}
            accessibilityRole="header"
            style={styles.title}
          >
            {project.name}
          </Text>
          <Text style={styles.titleChevron}>⌄</Text>
        </Pressable>
      </View>
      {(error || chat.error || connectionError) && (
        <View style={styles.errorBox}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error || chat.error || connectionError}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!enabled || loading}
            onPress={() => {
              void refresh
                .current()
                .catch((cause) => setError(errorMessage(cause)));
              void load(threadId);
              chat.retry();
            }}
          >
            <Text style={styles.action}>再読み込み</Text>
          </Pressable>
        </View>
      )}
      {!!notice && (
        <View style={styles.noticeBox} accessibilityLiveRegion="polite">
          <Text style={styles.notice}>{notice}</Text>
        </View>
      )}
      <FlatList
        ref={list}
        testID="chat-messages"
        style={styles.messages}
        data={messages}
        keyExtractor={(m) => m.id}
        renderItem={({ item, index }) => messageRow(item, index)}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        onScrollBeginDrag={() => {
          initialScroll.current = false;
        }}
        onScroll={({ nativeEvent }) => {
          const nearEnd =
            nativeEvent.contentSize.height -
              nativeEvent.contentOffset.y -
              nativeEvent.layoutMeasurement.height <
            80;
          followingLatest.current = nearEnd;
          if (
            shouldPinChatTop({
              contentHeight: nativeEvent.contentSize.height,
              viewportHeight: nativeEvent.layoutMeasurement.height,
              offsetY: nativeEvent.contentOffset.y,
            })
          )
            list.current?.scrollToOffset({ offset: 0, animated: false });
        }}
        scrollEventThrottle={16}
        onLayout={({ nativeEvent }) => {
          listHeight.current = nativeEvent.layout.height;
        }}
        onContentSizeChange={(_width, height) => {
          const scrollToLatest = (animated: boolean) => {
            const offset = chatEndOffset(height, listHeight.current);
            if (offset === null) list.current?.scrollToEnd({ animated });
            else list.current?.scrollToOffset({ offset, animated });
          };
          if (scrollAfterSend.current) {
            scrollAfterSend.current = false;
            scrollToLatest(true);
          } else if (scrollTarget.current) {
            const index = messages.findIndex(
              (message) => message.id === scrollTarget.current,
            );
            if (index >= 0) {
              scrollTarget.current = null;
              initialScroll.current = false;
              followingLatest.current = false;
              if (index === 0)
                list.current?.scrollToOffset({
                  offset: 0,
                  animated: false,
                });
              else
                list.current?.scrollToIndex({
                  index,
                  animated: false,
                  viewPosition: 0.2,
                });
            }
          } else if (
            (!result || threadId) &&
            messages.length &&
            (initialScroll.current || followingLatest.current)
          ) {
            scrollToLatest(false);
          }
        }}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          const id = messages[index]?.id;
          list.current?.scrollToOffset({
            offset: averageItemLength * index,
            animated: false,
          });
          if (scrollRetry.current) clearTimeout(scrollRetry.current);
          if (++scrollFailures.current <= 3)
            scrollRetry.current = setTimeout(() => {
              const currentIndex = displayedMessages.current.findIndex(
                (message) => message.id === id,
              );
              if (currentIndex >= 0 && target.current === threadId)
                list.current?.scrollToIndex({
                  index: currentIndex,
                  animated: false,
                  viewPosition: 0.2,
                });
            }, 100);
        }}
        contentContainerStyle={[styles.list, ipadContentWidth(840)]}
        ListEmptyComponent={
          !loading ? (
            <Text style={styles.empty}>
              {result
                ? "一致する投稿はありません。"
                : "まだメッセージはありません。"}
            </Text>
          ) : undefined
        }
        ListHeaderComponent={
          <>
            {!threadId && result && (
              <View style={styles.metaRow}>
                <Text style={styles.meta}>
                  {result.messages.length}件
                  {result.truncated ? "（最新50件）" : ""}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    initialScroll.current = true;
                    followingLatest.current = true;
                    setResult(null);
                  }}
                >
                  <Text style={styles.action}>会話に戻る</Text>
                </Pressable>
              </View>
            )}
            {!enabled && (
              <Text style={styles.meta}>接続後にチャットを利用できます。</Text>
            )}
            {loading && (
              <ActivityIndicator
                accessibilityLabel="チャットを読み込み中"
                color={colors.primary}
              />
            )}
            {(!result || threadId) && nextBefore ? (
              <Pressable
                accessibilityRole="button"
                disabled={!enabled || loading}
                onPress={() => {
                  initialScroll.current = false;
                  followingLatest.current = false;
                  void load(threadId, nextBefore);
                }}
              >
                <Text style={styles.loadOlder}>
                  {threadId ? "以前の返信を表示" : "過去の投稿を読み込む"}
                </Text>
              </Pressable>
            ) : null}
          </>
        }
      />
      {(!threadId || rootId) && (
        <SafeAreaView
          edges={keyboardVisible ? [] : ["bottom"]}
          style={styles.composerSafeArea}
        >
          <ScrollView
            ref={composerScroll}
            style={styles.composerViewport}
            keyboardShouldPersistTaps="handled"
            onLayout={revealComposer}
            onContentSizeChange={revealComposer}
          >
            <View
              style={[styles.composer, ipadContentWidth(840)]}
              testID="chat-composer"
            >
              {query && editable && !sending && (
                <ScrollView
                  style={[
                    styles.mentionSuggestions,
                    {
                      height: Math.min(
                        suggestionsHeight || 120,
                        keyboardVisible ? 120 : 180,
                      ),
                    },
                  ]}
                  onContentSizeChange={(_width, height) =>
                    setSuggestionsHeight(height)
                  }
                  keyboardShouldPersistTaps="always"
                  accessibilityLabel="メンションの候補"
                  nestedScrollEnabled
                >
                  {candidates.length ? (
                    candidates.map((person) => (
                      <Pressable
                        key={person.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${person.name}にメンション`}
                        onPress={() => selectMention(person, true)}
                        style={styles.mentionOption}
                      >
                        <Avatar person={person} size={26} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.author}>{person.name}</Text>
                          <Text style={styles.meta}>{person.email}</Text>
                        </View>
                      </Pressable>
                    ))
                  ) : (
                    <Text style={styles.meta}>該当するメンバーがいません</Text>
                  )}
                </ScrollView>
              )}
              {draft.files.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="添付ファイルを確認"
                  onPress={() => {
                    Keyboard.dismiss();
                    setAttachmentsVisible(true);
                  }}
                >
                  <Text style={styles.attachedCount}>
                    📎 添付 {draft.files.length}件
                  </Text>
                </Pressable>
              )}
              <View style={styles.composerRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="ファイルを添付"
                  disabled={!editable || sending || uploading}
                  style={styles.plusButton}
                  onPress={() => {
                    Keyboard.dismiss();
                    setMentionFocused(false);
                    setAttachmentsVisible(true);
                  }}
                >
                  <Text style={styles.plusText}>＋</Text>
                </Pressable>
                <TextInput
                  ref={composer}
                  accessibilityLabel={
                    threadId ? "スレッドへの返信" : "メッセージ"
                  }
                  style={[
                    styles.composerInput,
                    styles.inputFlex,
                    { maxHeight: compactInputHeight },
                  ]}
                  onChangeText={(body) => {
                    const removed = mentionDeletionFromChange(
                      draft.body,
                      body,
                      draft.mentions,
                      selection,
                    );
                    if (removed) {
                      pendingCursor.current = removed.cursor;
                      committedMention.current = null;
                      update({
                        body: removed.body,
                        mentions: removed.mentions,
                      });
                      setSelection({
                        start: removed.cursor,
                        end: removed.cursor,
                      });
                    } else update({ body });
                    setMentionFocused(!removed);
                  }}
                  onSelectionChange={({ nativeEvent: { selection } }) =>
                    setSelection(selection)
                  }
                  onFocus={() => {
                    setMentionFocused(true);
                    revealComposer();
                  }}
                  placeholder={threadId ? "スレッドに返信する…" : "メッセージ"}
                  placeholderTextColor={colors.mutedForeground}
                  editable={editable && !sending}
                  multiline
                  submitBehavior="newline"
                  maxLength={10000}
                >
                  <Text style={styles.composerText}>
                    {draftSegments.map((part) => (
                      <Text
                        key={part.start}
                        style={
                          selectedTokens.has(part.text)
                            ? styles.composerMention
                            : undefined
                        }
                      >
                        {part.text}
                      </Text>
                    ))}
                  </Text>
                </TextInput>
                {(keyboardVisible ||
                  Boolean(draft.body.trim()) ||
                  draft.files.length > 0) && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={threadId ? "返信" : "送信"}
                    onPress={() => void send()}
                    disabled={
                      !editable ||
                      sending ||
                      uploading ||
                      (!draft.body.trim() && !draft.files.length)
                    }
                    style={[
                      styles.send,
                      (!editable ||
                        sending ||
                        uploading ||
                        (!draft.body.trim() && !draft.files.length)) &&
                        styles.disabled,
                    ]}
                  >
                    {sending ? (
                      <ActivityIndicator color={colors.primaryForeground} />
                    ) : (
                      <Text style={styles.sendText}>↑</Text>
                    )}
                  </Pressable>
                )}
              </View>
            </View>
          </ScrollView>
        </SafeAreaView>
      )}
      {safety && (
        <SafetySheet
          key={`${safety.target.userId}:${safety.target.messageId ?? ""}`}
          snapshot={snapshot}
          target={safety.target}
          visible={safety.open}
          disabled={!editable}
          onClose={() =>
            setSafety((current) => current && { ...current, open: false })
          }
          onDone={setNotice}
          onChanged={() => {
            void reloadAfterSafety();
          }}
        />
      )}
      <ChatOptionsSheet
        visible={optionsVisible}
        title={project.name}
        onClose={() => {
          Keyboard.dismiss();
          setOptionsVisible(false);
        }}
      >
        <Text style={styles.author}>メッセージを検索</Text>
        <View style={styles.search}>
          <TextInput
            accessibilityLabel="チャットの本文を検索"
            style={styles.input}
            value={search}
            onChangeText={setSearch}
            placeholder="本文を検索（2文字以上）"
            placeholderTextColor={colors.mutedForeground}
            maxLength={100}
            editable={enabled && !searching}
            returnKeyType="search"
            onSubmitEditing={() => void searchMessages()}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!enabled || searching || search.trim().length < 2}
            onPress={() => void searchMessages()}
          >
            <Text style={styles.action}>{searching ? "検索中…" : "検索"}</Text>
          </Pressable>
        </View>
        {!!error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
      </ChatOptionsSheet>
      <ModalSheet
        visible={attachmentsVisible}
        title="ファイルを添付"
        onClose={() => {
          if (!uploading) setAttachmentsVisible(false);
        }}
      >
        {attachmentsVisible && (
          <View style={styles.attachmentPanel}>
            <AttachmentField
              key={rootId ?? "channel"}
              projectId={project.id}
              files={draft.files}
              onChange={(files) => update({ files })}
              disabled={!editable || sending}
              onBusy={setUploading}
            />
            <Text style={styles.meta}>添付は投稿から7日間保存されます。</Text>
          </View>
        )}
      </ModalSheet>
      <ModalSheet
        visible={Boolean(editing)}
        title="メッセージを編集"
        onClose={() => {
          if (!sending) setEditing(null);
        }}
      >
        {!!error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <TextInput
          accessibilityLabel="メッセージの内容"
          value={editBody}
          onChangeText={setEditBody}
          style={[styles.composerInput, styles.editInput]}
          editable={!sending}
          multiline
          maxLength={10000}
        />
        <Text style={styles.meta}>作成済みのタスクには反映されません。</Text>
        <Pressable
          accessibilityRole="button"
          disabled={!editable || sending || !editBody.trim()}
          style={styles.saveEdit}
          onPress={() => void saveEdit()}
        >
          <Text style={styles.saveEditText}>変更を保存</Text>
        </Pressable>
      </ModalSheet>
      <ModalSheet
        visible={Boolean(deleting)}
        title="メッセージを削除"
        onClose={() => {
          if (!sending) setDeleting(null);
        }}
      >
        <View style={styles.deletePanel}>
          <Text style={styles.body}>
            このメッセージを削除しますか？削除した本文は元に戻せません。返信と作成済みのタスクは残ります。
          </Text>
          {!!error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={!editable || sending}
            style={styles.deleteConfirm}
            onPress={() => void removeMessage()}
          >
            <Text style={styles.saveEditText}>
              {sending ? "削除中…" : "削除する"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={sending}
            onPress={() => setDeleting(null)}
          >
            <Text style={styles.action}>キャンセル</Text>
          </Pressable>
        </View>
      </ModalSheet>
    </View>
  );
}
const createStyles = (c: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, minHeight: 0 },
    messages: { flex: 1, minHeight: 0 },
    header: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 56,
      paddingHorizontal: 6,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
      backgroundColor: c.card,
    },
    backButton: {
      width: 44,
      height: 48,
      alignItems: "center",
      justifyContent: "center",
    },
    backArrow: { color: c.foreground, fontSize: 38, lineHeight: 42 },
    channelTitle: {
      flex: 1,
      minHeight: 52,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingRight: 16,
    },
    title: {
      flexShrink: 1,
      color: c.foreground,
      fontSize: 18,
      fontWeight: "700",
    },
    titleChevron: { color: c.mutedForeground, fontSize: 20, marginTop: 9 },
    list: { paddingHorizontal: 16, paddingBottom: 16, flexGrow: 1 },
    message: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
      paddingVertical: 16,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    messageContent: { flex: 1, gap: 8, minWidth: 0 },
    ownMessage: {
      backgroundColor: c.accent,
      borderRadius: 10,
      paddingHorizontal: 10,
    },
    messageMention: {
      color: c.mentionForeground,
      fontWeight: "700",
      backgroundColor: c.mentionBackground,
    },
    composerMention: { color: c.mentionForeground },
    composerText: { color: c.foreground, fontSize: 16, lineHeight: 22 },
    deletedMessage: { color: c.mutedForeground, fontStyle: "italic" },
    deleteAction: { color: c.destructive, fontSize: 13, paddingVertical: 7 },
    deletePanel: { padding: 16, gap: 16 },
    deleteConfirm: {
      padding: 12,
      borderRadius: 10,
      backgroundColor: c.destructive,
      alignItems: "center",
    },
    metaRow: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 7,
    },
    author: { fontWeight: "700", fontSize: 14, color: c.foreground },
    meta: { fontSize: 11, color: c.mutedForeground },
    body: { fontSize: 15, lineHeight: 23, color: c.foreground },
    actions: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 14,
    },
    action: {
      color: c.primary,
      fontSize: 13,
      fontWeight: "600",
      paddingVertical: 7,
    },
    reply: {
      color: c.primary,
      fontSize: 13,
      fontWeight: "600",
      paddingVertical: 7,
      paddingHorizontal: 8,
      backgroundColor: c.accent,
      borderRadius: 7,
    },
    foldButton: { minHeight: 44, justifyContent: "center" },
    foldText: { color: c.mutedForeground, fontSize: 14, fontWeight: "600" },
    moreButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    moreText: {
      color: c.mutedForeground,
      fontSize: 22,
      fontWeight: "700",
      lineHeight: 24,
    },
    noticeBox: { paddingVertical: 8, paddingHorizontal: 12 },
    notice: { color: c.foreground, fontSize: 13 },
    divider: { color: c.mutedForeground, fontSize: 12, paddingVertical: 14 },
    search: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingBottom: 10,
    },
    input: {
      flex: 1,
      minWidth: 0,
      padding: 10,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 10,
      color: c.foreground,
      backgroundColor: c.card,
    },
    errorBox: { paddingVertical: 8, paddingHorizontal: 12 },
    error: { color: c.destructive, fontSize: 13 },
    empty: { color: c.mutedForeground, padding: 24, textAlign: "center" },
    loadOlder: { color: c.primary, padding: 12, textAlign: "center" },
    composer: {
      backgroundColor: c.card,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
    },
    composerSafeArea: {
      flexShrink: 1,
      maxHeight: "65%",
      backgroundColor: c.card,
      borderTopWidth: 1,
      borderColor: c.border,
    },
    composerViewport: { flexGrow: 0, flexShrink: 1 },
    composerRow: { flexDirection: "row", gap: 8, alignItems: "flex-end" },
    composerInput: {
      color: c.foreground,
      backgroundColor: c.background,
      padding: 10,
      fontSize: 16,
      lineHeight: 22,
      minHeight: 44,
      maxHeight: 130,
      textAlignVertical: "top",
      borderRadius: 14,
    },
    inputFlex: { flex: 1 },
    editInput: { minHeight: 90, margin: 16 },
    plusButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.muted,
    },
    plusText: { color: c.foreground, fontSize: 26, lineHeight: 32 },
    attachedCount: {
      color: c.primary,
      fontSize: 12,
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    attachmentPanel: { paddingHorizontal: 16, paddingBottom: 20, gap: 12 },
    mentionSuggestions: {
      flexGrow: 0,
      flexShrink: 1,
      maxHeight: 180,
      backgroundColor: c.background,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 10,
      padding: 6,
    },
    mentionOption: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      padding: 9,
    },
    send: {
      backgroundColor: c.primary,
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: "center",
      justifyContent: "center",
    },
    sendText: {
      color: c.primaryForeground,
      fontWeight: "700",
      fontSize: 26,
      lineHeight: 30,
    },
    saveEdit: {
      backgroundColor: c.primary,
      borderRadius: 10,
      paddingHorizontal: 22,
      paddingVertical: 11,
      margin: 16,
      alignItems: "center",
    },
    saveEditText: { color: c.primaryForeground, fontWeight: "700" },
    disabled: { opacity: 0.45 },
  });
