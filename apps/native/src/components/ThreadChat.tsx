import type {
  Attachment,
  ChatPage,
  ChatThreadPage,
  Project,
  Snapshot,
  ThreadMessage,
} from "@taskroom/shared";
import { ATTACHMENT_RETENTION_MS } from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { shareAttachment, type UploadedFile } from "../lib/attachments";
import { useChatRead } from "../lib/chat-read";
import { hasMention, mentionToken } from "../lib/mentions";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { AttachmentField } from "./AttachmentField";
import { Avatar } from "./Avatar";
import { ModalSheet } from "./ModalSheet";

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
    [searching, setSearching] = useState(false),
    [result, setResult] = useState<{
      messages: ThreadMessage[];
      attachments: Attachment[];
      truncated: boolean;
    } | null>(null);
  const [editing, setEditing] = useState<ThreadMessage | null>(null),
    [editBody, setEditBody] = useState("");
  const request = useRef<AbortController | null>(null),
    searchRequest = useRef<AbortController | null>(null),
    syncedRevision = useRef(snapshot.serverTime),
    refresh = useRef(onRefresh),
    target = useRef(threadId);
  const list = useRef<FlatList<ThreadMessage>>(null),
    composer = useRef<TextInput>(null),
    currentThread = useRef(thread),
    currentFeed = useRef(feed),
    scrollTarget = useRef<string | null>(null),
    scrollAfterSend = useRef(false),
    scrollFailures = useRef(0),
    displayedMessages = useRef<ThreadMessage[]>([]),
    scrollRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    async (id: string | null, before?: number) => {
      if (!enabled) return;
      request.current?.abort();
      const controller = new AbortController();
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
        if (!controller.signal.aborted) setError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [enabled, project.id],
  );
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
    void load(threadId);
  }, [load, threadId, snapshot.serverTime]);
  useEffect(() => () => searchRequest.current?.abort(), []);
  useEffect(
    () => () => {
      if (scrollRetry.current) clearTimeout(scrollRetry.current);
    },
    [],
  );
  useEffect(() => {
    if (!enabled || !threadId) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!sending && !uploading) {
        setThreadId(null);
        setThread(null);
        scrollTarget.current = null;
      }
      return true;
    });
    return () => listener.remove();
  }, [enabled, threadId, sending, uploading]);
  useEffect(() => {
    if (requestedMessage?.projectId === project.id) {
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
  function openThread(id: string) {
    if (sending || uploading) return;
    setThread(null);
    setThreadId(id);
    scrollTarget.current = id;
    scrollFailures.current = 0;
    setError("");
  }
  function back() {
    if (sending || uploading) return;
    if (threadId) {
      setThreadId(null);
      setThread(null);
      scrollTarget.current = null;
    } else onBack();
  }
  async function refreshAfterWrite() {
    const refreshed = await refresh.current().catch(() => false);
    await load(target.current);
    if (!refreshed)
      setError(
        "投稿は保存されましたが、最新の同期に失敗しました。再読み込みしてください。",
      );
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
    const key = `${project.id}:${rootId ?? "channel"}`;
    try {
      const input = {
        projectId: project.id,
        body: draft.body.trim(),
        mentions: draft.mentions
          .filter(
            (m) =>
              people.some((p) => p.id === m.id) &&
              hasMention(draft.body, m.token),
          )
          .map((m) => m.id),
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
      setResult(null);
      scrollAfterSend.current = true;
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
    try {
      const page = await api.threads.search(
        { projectId: project.id, query: search.trim() },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setResult(page);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      setSearching(false);
    }
  }
  async function saveEdit() {
    if (!editing || sending || !editable || !editBody.trim()) return;
    setSending(true);
    setError("");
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
  function messageRow(message: ThreadMessage, index: number) {
    const person = people.find((p) => p.id === message.authorId),
      own = message.authorId === snapshot.user.id;
    const taskId =
      snapshot.tasks.find((task) => task.sourceMessageId === message.id)?.id ??
      message.taskId;
    return (
      <View>
        <View style={styles.message} testID={`chat-message-${message.id}`}>
          <Avatar person={person} size={32} />
          <View style={styles.messageContent}>
            <View style={styles.metaRow}>
              <Text style={styles.author}>{person?.name ?? "元メンバー"}</Text>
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
              {message.version > 1 && <Text style={styles.meta}>編集済み</Text>}
            </View>
            <Text style={styles.body}>{message.body}</Text>
            {attachments
              .filter(
                (file) =>
                  file.targetType === "message" &&
                  file.targetId === message.id &&
                  Date.parse(message.createdAt) >
                    Date.parse(snapshot.serverTime) - ATTACHMENT_RETENTION_MS,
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
              {(own || project.role === "admin") && (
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
    <View style={styles.container}>
      <FlatList
        ref={list}
        data={messages}
        keyExtractor={(m) => m.id}
        renderItem={({ item, index }) => messageRow(item, index)}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (scrollAfterSend.current) {
            scrollAfterSend.current = false;
            list.current?.scrollToEnd({ animated: true });
          } else if (scrollTarget.current) {
            const index = messages.findIndex(
              (message) => message.id === scrollTarget.current,
            );
            if (index >= 0) {
              scrollTarget.current = null;
              if (index === 0)
                list.current?.scrollToOffset({ offset: 0, animated: false });
              else
                list.current?.scrollToIndex({
                  index,
                  animated: false,
                  viewPosition: 0.2,
                });
            }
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
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          !loading ? (
            <Text style={styles.empty}>
              {result
                ? "一致する投稿はありません。"
                : "まだメッセージはありません。"}
            </Text>
          ) : null
        }
        ListHeaderComponent={
          <>
            <View style={styles.header}>
              <Pressable
                accessibilityRole="button"
                disabled={sending || uploading}
                onPress={back}
              >
                <Text style={styles.action}>
                  {threadId ? "‹ チャットに戻る" : "‹ プロジェクトを選び直す"}
                </Text>
              </Pressable>
              <Text accessibilityRole="header" style={styles.title}>
                {threadId ? "スレッド" : `${project.name}のチャット`}
              </Text>
            </View>
            {!threadId && (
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
                  <Text style={styles.action}>
                    {searching ? "検索中…" : "検索"}
                  </Text>
                </Pressable>
              </View>
            )}
            {!threadId && result && (
              <View style={styles.metaRow}>
                <Text style={styles.meta}>
                  {result.messages.length}件
                  {result.truncated ? "（最新50件）" : ""}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setResult(null)}
                >
                  <Text style={styles.action}>会話に戻る</Text>
                </Pressable>
              </View>
            )}
            {(error || chat.error) && (
              <View style={styles.errorBox}>
                <Text accessibilityRole="alert" style={styles.error}>
                  {error || chat.error}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={!enabled || loading}
                  onPress={() => {
                    void load(threadId);
                    chat.retry();
                  }}
                >
                  <Text style={styles.action}>再読み込み</Text>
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
                onPress={() => void load(threadId, nextBefore)}
              >
                <Text style={styles.loadOlder}>
                  {threadId ? "以前の返信を表示" : "過去の投稿を読み込む"}
                </Text>
              </Pressable>
            ) : null}
          </>
        }
        ListFooterComponent={
          !threadId || rootId ? (
            <View style={styles.composer}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {people.map((person) => (
                  <Pressable
                    accessibilityRole="button"
                    key={person.id}
                    disabled={!editable || sending}
                    onPress={() => {
                      const token = mentionToken(person, people);
                      update({
                        body: `${draft.body}${draft.body && !draft.body.endsWith(" ") ? " " : ""}${token} `,
                        mentions: [
                          ...draft.mentions.filter((m) => m.id !== person.id),
                          { id: person.id, token },
                        ],
                      });
                      composer.current?.focus();
                    }}
                  >
                    <Text style={styles.mention}>@{person.name}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <AttachmentField
                key={rootId ?? "channel"}
                projectId={project.id}
                files={draft.files}
                onChange={(files) => update({ files })}
                disabled={!editable || sending}
                onBusy={setUploading}
              />
              <TextInput
                ref={composer}
                accessibilityLabel={
                  threadId ? "スレッドへの返信" : "メッセージ"
                }
                style={styles.composerInput}
                value={draft.body}
                onChangeText={(body) => update({ body })}
                placeholder={
                  threadId ? "スレッドに返信する…" : "メッセージを書く"
                }
                placeholderTextColor={colors.mutedForeground}
                editable={editable && !sending}
                multiline
                maxLength={10000}
              />
              <View style={styles.sendRow}>
                <Text style={styles.meta}>添付は投稿から7日間保存</Text>
                <Pressable
                  accessibilityRole="button"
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
                  <Text style={styles.sendText}>
                    {sending ? "送信中…" : threadId ? "返信" : "送信"}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null
        }
        ListFooterComponentStyle={styles.composerFooter}
      />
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
          style={styles.composerInput}
          editable={!sending}
          multiline
          maxLength={10000}
        />
        <Text style={styles.meta}>作成済みのタスクには反映されません。</Text>
        <Pressable
          accessibilityRole="button"
          disabled={!editable || sending || !editBody.trim()}
          style={styles.send}
          onPress={() => void saveEdit()}
        >
          <Text style={styles.sendText}>変更を保存</Text>
        </Pressable>
      </ModalSheet>
    </View>
  );
}
const createStyles = (c: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, minHeight: 0 },
    header: { paddingVertical: 10, gap: 8 },
    title: { color: c.foreground, fontSize: 18, fontWeight: "700" },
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
    errorBox: { paddingVertical: 8 },
    error: { color: c.destructive, fontSize: 13 },
    empty: { color: c.mutedForeground, padding: 24, textAlign: "center" },
    loadOlder: { color: c.primary, padding: 12, textAlign: "center" },
    composerFooter: { flexGrow: 1, justifyContent: "flex-end" },
    composer: {
      backgroundColor: c.card,
      padding: 12,
      borderTopWidth: 1,
      borderColor: c.border,
      gap: 8,
    },
    composerInput: {
      color: c.foreground,
      backgroundColor: c.background,
      padding: 12,
      minHeight: 70,
      maxHeight: 130,
      textAlignVertical: "top",
      borderRadius: 10,
    },
    mention: {
      color: c.primary,
      fontSize: 12,
      paddingVertical: 6,
      paddingHorizontal: 9,
    },
    sendRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    send: {
      backgroundColor: c.primary,
      borderRadius: 10,
      paddingHorizontal: 22,
      paddingVertical: 11,
    },
    sendText: { color: c.primaryForeground, fontWeight: "700" },
    disabled: { opacity: 0.45 },
  });
