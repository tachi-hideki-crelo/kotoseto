import type { WidgetSlot } from "@taskroom/api/mobile";
import {
  type Attachment,
  DEFAULT_LAYOUT,
  filterTasks,
  type Layout,
  type Message,
  type Notification,
  type SummaryCard,
  summarizeTasks,
  tokyoDate,
  type ViewConfig,
  viewForScope,
  viewSelections,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AttachmentField } from "../components/AttachmentField";
import { Avatar } from "../components/Avatar";
import { CompletedTaskHistory } from "../components/CompletedTaskHistory";
import { ModalSheet } from "../components/ModalSheet";
import { Notes } from "../components/Notes";
import { ProfileSettings } from "../components/ProfileSettings";
import {
  SUMMARY_LABELS,
  TaskCollectionSheet,
} from "../components/TaskCollectionSheet";
import { TaskItem as TaskRow } from "../components/TaskItem";
import { TaskView } from "../components/TaskView";
import { api, errorMessage } from "../lib/api";
import { shareAttachment, type UploadedFile } from "../lib/attachments";
import { authClient } from "../lib/auth";
import { monthGrid } from "../lib/calendar";
import { mergeChatMessages, useChatRead } from "../lib/chat-read";
import { parseHomeLink, tasksForWidget } from "../lib/home-link";
import { hasMention, mentionToken } from "../lib/mentions";
import { operationFor, type PendingOperation } from "../lib/operation";
import { disablePush, enablePush, isPushEnabled } from "../lib/push";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { fetchWidgetMonth } from "../lib/widget-calendar-api";
import { useWorkspace } from "../lib/workspace";

type ViewMode =
  | "page"
  | "list"
  | "calendar"
  | "cards"
  | "chat"
  | "history"
  | "notes";
interface ChatDraft {
  body: string;
  mentions: { id: string; token: string }[];
  files: UploadedFile[];
}
const emptyChatDraft: ChatDraft = { body: "", mentions: [], files: [] };

export default function HomeRoute() {
  const { userId } = useWorkspace();
  return <HomeScreen key={userId ?? "anonymous"} />;
}

function HomeScreen() {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const params = useLocalSearchParams<{
    project?: string;
    mode?: string;
    message?: string;
    widget?: string;
    month?: string;
  }>();
  const snapshot = workspace.data;
  const [busy, setBusy] = useState(false);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [summaryCard, setSummaryCard] = useState<SummaryCard | null>(null);
  const [calendarDay, setCalendarDay] = useState<{
    date: string;
    view?: ViewConfig;
  } | null>(null);
  const [widgetConfig, setWidgetConfig] = useState<WidgetSlot | null>(null);
  const [widgetTitle, setWidgetTitle] = useState("");
  const [monthResult, setMonthResult] = useState<{
    key: string;
    counts: Record<string, number>;
  } | null>(null);
  const [monthError, setMonthError] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("page");
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [chatDrafts, setChatDrafts] = useState<Record<string, ChatDraft>>({});
  const [uploading, setUploading] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const [olderByProject, setOlderByProject] = useState<
    Record<string, Message[]>
  >({});
  const [directByProject, setDirectByProject] = useState<
    Record<string, Message[]>
  >({});
  const [noMoreMessages, setNoMoreMessages] = useState<Record<string, boolean>>(
    {},
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [chatSearchDraft, setChatSearchDraft] = useState<{
    projectId: string;
    value: string;
  } | null>(null);
  const [chatSearchResult, setChatSearchResult] = useState<{
    projectId: string;
    query: string;
    messages: Message[];
    truncated: boolean;
  } | null>(null);
  const [chatSearching, setChatSearching] = useState(false);
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [pendingMove, setPendingMove] = useState<{
    id: string;
    offset: -1 | 1;
  } | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const pendingMessages = useRef<Record<string, PendingOperation>>({});
  const pendingLayout = useRef<PendingOperation | null>(null);
  const project = snapshot?.projects.find((p) => p.id === selectedProject);
  const visibleProject =
    project ?? (mode === "chat" ? null : (snapshot?.projects[0] ?? null));
  const chatSearchText =
    chatSearchDraft && chatSearchDraft.projectId === visibleProject?.id
      ? chatSearchDraft.value
      : "";
  const activeChatSearch =
    chatSearchResult?.projectId === visibleProject?.id
      ? chatSearchResult
      : null;
  const chat = useChatRead(
    snapshot,
    mode === "chat" ? (visibleProject?.id ?? null) : null,
    mode === "chat" &&
      focused &&
      workspace.online &&
      !workspace.authInvalid &&
      !showNotifications &&
      !showSettings &&
      !activeChatSearch,
    () => workspace.refresh(),
  );
  const chatUnread =
    snapshot?.projects.reduce(
      (count, item) => count + (snapshot.chatStates?.[item.id]?.unread ?? 0),
      0,
    ) ?? 0;
  const chatDraft = visibleProject
    ? (chatDrafts[visibleProject.id] ?? emptyChatDraft)
    : emptyChatDraft;
  const unreadCount =
    snapshot?.notifications.filter((item) => !item.readAt).length ?? 0;
  const baseView = DEFAULT_LAYOUT.views[0];
  const view: ViewConfig = {
    ...baseView,
    type:
      mode === "chat" ||
      mode === "page" ||
      mode === "history" ||
      mode === "notes"
        ? "list"
        : mode,
    projectId: project?.id ?? null,
  };
  const tasks = snapshot
    ? widgetConfig
      ? tasksForWidget(
          snapshot.tasks,
          widgetConfig,
          snapshot.user.id,
          mode === "calendar",
        )
      : filterTasks(snapshot.tasks, view, snapshot.user.id)
    : [];
  const summary =
    (project
      ? snapshot?.taskSummaries?.projects[project.id]?.all
      : snapshot?.taskSummaries?.all) ?? summarizeTasks(tasks);
  const calendar = useMemo(() => monthGrid(tasks, month), [tasks, month]);

  useEffect(() => {
    if (!workspace.userId) {
      setPushEnabled(false);
      return;
    }
    let current = true;
    void isPushEnabled(workspace.userId)
      .then((enabled) => {
        if (current) setPushEnabled(enabled);
      })
      .catch(() => {
        if (current) setPushEnabled(false);
      });
    return () => {
      current = false;
    };
  }, [workspace.userId]);

  useEffect(() => {
    if (!snapshot || !workspace.userId || workspace.authInvalid) return;
    if (
      ![
        params.project,
        params.mode,
        params.message,
        params.widget,
        params.month,
      ].some((value) => value !== undefined)
    )
      return;
    let current = true;
    async function openLink() {
      try {
        const target = parseHomeLink({
          project: params.project,
          mode: params.mode,
          message: params.message,
          widget: params.widget,
          month: params.month,
        });
        if (!target) return;
        if (
          target.project &&
          !snapshot?.projects.some((item) => item.id === target.project)
        )
          throw new Error("このプロジェクトにはアクセスできません");
        let config: WidgetSlot | null = null;
        let title = "";
        if (target.widget) {
          if (!workspace.online)
            throw new Error("接続してウィジェットのタスクを確認してください");
          const data = await api.widgets.read();
          const slot = data.slots.find((item) => item.slot === target.widget);
          if (
            !slot ||
            slot.accessRevoked ||
            (slot.projectId &&
              !snapshot?.projects.some((item) => item.id === slot.projectId))
          )
            throw new Error("ウィジェットのアクセス権を確認してください");
          config = slot;
          title = slot.title;
        }
        if (
          target.message &&
          target.mode === "chat" &&
          target.project &&
          workspace.online
        ) {
          const { message } = await api.messages.get({ id: target.message });
          if (message.projectId !== target.project)
            throw new Error("通知の投稿を確認できませんでした");
          if (!current) return;
          setDirectByProject((state) => ({
            ...state,
            [message.projectId]: [
              ...(state[message.projectId] ?? []).filter(
                (item) => item.id !== message.id,
              ),
              message,
            ],
          }));
        }
        if (!current) return;
        setSelectedProject(config?.projectId ?? target.project ?? null);
        setWidgetConfig(config);
        setWidgetTitle(title);
        setMode(
          config
            ? config.kind === "calendar"
              ? "calendar"
              : "list"
            : target.mode,
        );
        if (target.month) setMonth(target.month);
        setSelectedDay(null);
      } catch (cause) {
        if (current) Alert.alert("画面を開けませんでした", errorMessage(cause));
      } finally {
        if (current)
          router.setParams({
            project: undefined,
            mode: undefined,
            message: undefined,
            widget: undefined,
            month: undefined,
          });
      }
    }
    void openLink();
    return () => {
      current = false;
    };
  }, [
    snapshot,
    workspace.userId,
    workspace.authInvalid,
    workspace.online,
    params.project,
    params.mode,
    params.message,
    params.widget,
    params.month,
  ]);

  useEffect(() => {
    if (
      !snapshot?.serverTime ||
      mode !== "calendar" ||
      widgetConfig?.kind !== "calendar" ||
      !workspace.userId ||
      workspace.authInvalid ||
      !workspace.online
    )
      return;
    let current = true;
    const key = `${workspace.userId}:${widgetConfig.slot}:${month}`;
    setMonthError(null);
    void fetchWidgetMonth(widgetConfig.slot, month)
      .then((data) => {
        if (current)
          setMonthResult({
            key,
            counts: Object.fromEntries(
              data.days.map((day) => [day.date, day.count]),
            ),
          });
      })
      .catch((cause) => {
        if (current) setMonthError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [
    mode,
    widgetConfig,
    month,
    workspace.userId,
    workspace.authInvalid,
    workspace.online,
    snapshot?.serverTime,
  ]);

  async function togglePush() {
    if (!workspace.editable || pushBusy || !workspace.userId) return;
    setPushBusy(true);
    try {
      if (pushEnabled) await disablePush();
      else await enablePush(workspace.userId);
      setPushEnabled(!pushEnabled);
    } catch (cause) {
      Alert.alert("プッシュ通知", errorMessage(cause));
    } finally {
      setPushBusy(false);
    }
  }

  function updateChatDraft(projectId: string, patch: Partial<ChatDraft>) {
    setChatDrafts((current) => ({
      ...current,
      [projectId]: { ...emptyChatDraft, ...current[projectId], ...patch },
    }));
  }

  function addMention(person: { id: string; name: string; email: string }) {
    if (!visibleProject || !snapshot || !workspace.editable) return;
    const people = snapshot.people.filter(
      (member) => member.projectId === visibleProject.id,
    );
    const token = mentionToken(person, people);
    updateChatDraft(visibleProject.id, {
      body: `${chatDraft.body}${chatDraft.body && !chatDraft.body.endsWith(" ") ? " " : ""}${token} `,
      mentions: [
        ...chatDraft.mentions.filter((mention) => mention.id !== person.id),
        { id: person.id, token },
      ],
    });
  }

  async function openAttachment(file: Attachment) {
    try {
      await shareAttachment(file);
    } catch (cause) {
      Alert.alert("添付ファイル", errorMessage(cause));
    }
  }

  async function readNotification(id?: string) {
    if (!workspace.editable) return;
    try {
      await api.notifications.read(id ? { id } : {});
      await workspace.refresh(true);
    } catch (cause) {
      Alert.alert("通知", errorMessage(cause));
    }
  }

  async function openNotification(item: Notification) {
    setShowNotifications(false);
    if (workspace.editable && !item.readAt) void readNotification(item.id);
    if (item.taskId) {
      router.push({ pathname: "/task/[id]", params: { id: item.taskId } });
      return;
    }
    if (item.messageId && workspace.online) {
      try {
        const result = await api.messages.get({ id: item.messageId });
        setDirectByProject((state) => ({
          ...state,
          [item.projectId]: [
            ...(state[item.projectId] ?? []).filter(
              (message) => message.id !== result.message.id,
            ),
            result.message,
          ],
        }));
      } catch (cause) {
        Alert.alert("投稿を開けませんでした", errorMessage(cause));
        return;
      }
    }
    setSelectedProject(item.projectId);
    setMode("chat");
  }

  async function saveLayout(
    layout: Layout,
    move: { id: string; offset: -1 | 1 },
  ) {
    if (!snapshot?.workspace || !workspace.editable || layoutBusy) return;
    setLayoutBusy(true);
    try {
      const input = {
        workspaceId: snapshot.workspace.id,
        layout,
        version: snapshot.layoutVersion,
      };
      pendingLayout.current = operationFor(
        pendingLayout.current,
        input,
        Crypto.randomUUID,
      );
      await api.layout.save({
        ...input,
        operationId: pendingLayout.current.id,
      });
      pendingLayout.current = null;
      setPendingMove(null);
      await workspace.refresh(true);
    } catch (cause) {
      if (
        cause &&
        typeof cause === "object" &&
        "code" in cause &&
        cause.code === "CONFLICT"
      ) {
        setPendingMove(move);
        Alert.alert(
          "ページ設定が更新されました",
          "並び替えは保持しました。最新のページを確認して再適用できます。",
        );
      } else {
        Alert.alert("ページ設定を保存できませんでした", errorMessage(cause));
      }
      await workspace.refresh(true);
    } finally {
      setLayoutBusy(false);
    }
  }

  function moveView(index: number, offset: -1 | 1) {
    if (!snapshot || !workspace.editable || layoutBusy) return;
    const next = [...snapshot.layout.views];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(index + offset, 0, item);
    void saveLayout(
      { ...snapshot.layout, views: next },
      { id: item.id, offset },
    );
  }

  function retryMove() {
    if (!snapshot || !pendingMove) return;
    const index = snapshot.layout.views.findIndex(
      (item) => item.id === pendingMove.id,
    );
    const nextIndex = index + pendingMove.offset;
    if (
      index < 0 ||
      nextIndex < 0 ||
      nextIndex >= snapshot.layout.views.length
    ) {
      setPendingMove(null);
      Alert.alert(
        "並び替えできません",
        "最新のページでビューの位置を確認してください。",
      );
      return;
    }
    moveView(index, pendingMove.offset);
  }

  async function loadOlderMessages() {
    if (!visibleProject || !workspace.online || loadingOlder) return;
    const projectId = visibleProject.id;
    const known = mergeChatMessages(
      projectId,
      olderByProject[projectId] ?? [],
      chat.messages,
    );
    const oldest = known[0];
    setLoadingOlder(true);
    try {
      const result = await api.messages.older({
        projectId,
        ...(oldest ? { before: oldest.createdAt, beforeId: oldest.id } : {}),
      });
      setOlderByProject((state) => ({
        ...state,
        [projectId]: [
          ...result,
          ...(state[projectId] ?? []).filter(
            (item) => !result.some((older) => older.id === item.id),
          ),
        ],
      }));
      if (result.length < 50)
        setNoMoreMessages((state) => ({ ...state, [projectId]: true }));
    } catch (cause) {
      Alert.alert("過去の投稿を取得できませんでした", errorMessage(cause));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function searchChat() {
    const query = chatSearchText.trim();
    if (
      !visibleProject ||
      !workspace.online ||
      chatSearching ||
      query.length < 2
    )
      return;
    const projectId = visibleProject.id;
    setChatSearching(true);
    try {
      const result = await api.messages.search({ projectId, query });
      setChatSearchResult({ projectId, query, ...result });
    } catch (cause) {
      Alert.alert("チャットを検索できませんでした", errorMessage(cause));
    } finally {
      setChatSearching(false);
    }
  }

  async function signIn() {
    setBusy(true);
    setLoginError(null);
    try {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: "/",
      });
      if (result.error)
        throw new Error(result.error.message ?? "ログインできませんでした");
      await workspace.refresh();
    } catch (cause) {
      setLoginError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await workspace.logout();
    } catch (cause) {
      Alert.alert("ログアウト", errorMessage(cause));
    }
  }

  async function sendMessage() {
    if (
      !visibleProject ||
      !workspace.editable ||
      uploading ||
      busy ||
      (!chatDraft.body.trim() && !chatDraft.files.length)
    )
      return;
    setBusy(true);
    try {
      const projectId = visibleProject.id;
      const people =
        snapshot?.people.filter((person) => person.projectId === projectId) ??
        [];
      const input = {
        projectId,
        body: chatDraft.body.trim(),
        mentions: chatDraft.mentions
          .filter(
            (mention) =>
              people.some((person) => person.id === mention.id) &&
              hasMention(chatDraft.body, mention.token),
          )
          .map((mention) => mention.id),
        attachmentIds: chatDraft.files.map((file) => file.id),
      };
      const pending = operationFor(
        pendingMessages.current[projectId] ?? null,
        input,
        Crypto.randomUUID,
      );
      pendingMessages.current[projectId] = pending;
      await api.messages.create({
        ...input,
        operationId: pending.id,
      });
      delete pendingMessages.current[projectId];
      updateChatDraft(projectId, emptyChatDraft);
      setChatSearchResult(null);
      await workspace.refresh(true);
    } catch (cause) {
      Alert.alert("送信できませんでした", errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  if (workspace.sessionPending || (workspace.loading && !snapshot))
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.foreground} />
        <Text style={styles.muted}>ワークスペースを読み込んでいます</Text>
      </SafeAreaView>
    );

  if (!workspace.userId || workspace.authInvalid)
    return (
      <SafeAreaView style={styles.center}>
        <View style={styles.brandIcon}>
          <Text style={styles.brandGlyph}>▦✓</Text>
        </View>
        <Text style={styles.brand}>コトセト</Text>
        <Text style={styles.loginHeadline}>
          チームの仕事を、ひとつの場所に。
        </Text>
        <Text style={styles.muted}>
          招待されたGoogleアカウントでログインしてください。
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={busy || !workspace.online}
          onPress={() => void signIn()}
          style={[
            styles.primaryButton,
            (busy || !workspace.online) && styles.disabled,
          ]}
        >
          <Text style={styles.primaryText}>
            {busy ? "接続中…" : "Googleでログイン"}
          </Text>
        </Pressable>
        {loginError && <Text style={styles.error}>{loginError}</Text>}
        {!workspace.online && (
          <Text style={styles.muted}>接続を確認してください。</Text>
        )}
      </SafeAreaView>
    );

  if (!snapshot)
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.brand}>コトセト</Text>
        <Text style={styles.muted}>
          {workspace.error ?? "タスクを読み込めませんでした"}
        </Text>
        <Pressable
          style={styles.primaryButton}
          onPress={() => void workspace.refresh()}
        >
          <Text style={styles.primaryText}>再接続</Text>
        </Pressable>
        <Pressable onPress={() => void logout()}>
          <Text style={styles.link}>ログアウト</Text>
        </Pressable>
      </SafeAreaView>
    );

  const messages = visibleProject
    ? mergeChatMessages(
        visibleProject.id,
        directByProject[visibleProject.id] ?? [],
        olderByProject[visibleProject.id] ?? [],
        chat.messages,
      )
    : [];
  const shownMessages = activeChatSearch?.messages ?? messages;
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>コトセト</Text>
          <Text style={styles.muted}>{snapshot.user.name} さん</Text>
        </View>
        <Pressable
          onPress={() => setShowSettings(true)}
          accessibilityRole="button"
          accessibilityLabel="設定とアカウント"
          style={styles.accountButton}
        >
          <Avatar person={snapshot.user} />
          <Text style={styles.link}>設定</Text>
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={() => setShowNotifications(true)}
        style={styles.notificationTrigger}
      >
        <Text style={styles.link}>
          通知 {unreadCount ? `● ${unreadCount}件` : "0件"}
        </Text>
      </Pressable>
      <View style={styles.sync}>
        <Pressable
          accessibilityRole="button"
          disabled={pushBusy || !workspace.editable}
          onPress={() => void togglePush()}
        >
          <Text style={styles.link}>
            プッシュ通知: {pushEnabled ? "オン" : "オフ"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/widgets")}
        >
          <Text style={styles.link}>ウィジェット設定 ›</Text>
        </Pressable>
      </View>
      <View style={[styles.sync, !workspace.editable && styles.offline]}>
        <Text style={styles.syncText}>
          {workspace.editable ? "同期中" : "閲覧のみ"} · 最終同期{" "}
          {new Date(snapshot.serverTime).toLocaleString("ja-JP")}
        </Text>
        <Pressable
          onPress={() => void workspace.refresh()}
          accessibilityRole="button"
        >
          <Text style={styles.link}>更新</Text>
        </Pressable>
      </View>
      {workspace.error && <Text style={styles.error}>{workspace.error}</Text>}
      {mode !== "page" && mode !== "chat" && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.projectScroll}
          contentContainerStyle={styles.chips}
        >
          <Pressable
            disabled={uploading}
            onPress={() => {
              setSelectedProject(null);
              setWidgetConfig(null);
            }}
            style={[styles.chip, !project && styles.activeChip]}
          >
            <Text style={!project ? styles.activeChipText : styles.chipText}>
              すべて
            </Text>
          </Pressable>
          {snapshot.projects.map((item) => (
            <Pressable
              key={item.id}
              disabled={uploading}
              onPress={() => {
                setSelectedProject(item.id);
                setWidgetConfig(null);
              }}
              style={[
                styles.chip,
                project?.id === item.id && styles.activeChip,
              ]}
            >
              <View style={[styles.dot, { backgroundColor: item.color }]} />
              <Text
                style={
                  project?.id === item.id
                    ? styles.activeChipText
                    : styles.chipText
                }
              >
                {item.emoji ? `${item.emoji} ` : ""}
                {item.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      <View style={styles.tabs}>
        {(["page", "chat", "history", "notes"] as const).map((item) => (
          <Pressable
            key={item}
            disabled={uploading}
            onPress={() => {
              setMode(item);
              setWidgetConfig(null);
              if (item === "chat") setSelectedProject(null);
            }}
            accessibilityRole="button"
            accessibilityLabel={
              item === "chat" && chatUnread
                ? `チャット、未読${chatUnread}件`
                : {
                    page: "タスクビュー",
                    history: "過去のタスク",
                    chat: "チャット",
                    notes: "メモ",
                  }[item]
            }
            style={[
              styles.tab,
              (mode === item ||
                (item === "page" &&
                  mode !== "history" &&
                  mode !== "chat" &&
                  mode !== "notes")) &&
                styles.activeTab,
            ]}
          >
            <Text
              style={[
                styles.tabText,
                (mode === item ||
                  (item === "page" &&
                    mode !== "history" &&
                    mode !== "chat" &&
                    mode !== "notes")) &&
                  styles.activeTabText,
              ]}
            >
              {
                {
                  page: "タスクビュー",
                  history: "過去のタスク",
                  chat: "チャット",
                  notes: "メモ",
                }[item]
              }
              {item === "chat" && chatUnread > 0 ? ` ${chatUnread}` : ""}
            </Text>
          </Pressable>
        ))}
      </View>
      {project?.role === "admin" && (
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            router.push({
              pathname: "/project/[id]",
              params: { id: project.id },
            })
          }
          style={styles.notificationTrigger}
        >
          <Text style={styles.link}>プロジェクトの設定 ›</Text>
        </Pressable>
      )}
      {mode !== "history" && mode !== "chat" && mode !== "notes" && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.projectScroll}
          contentContainerStyle={styles.chips}
        >
          {(["page", "list", "calendar", "cards"] as const).map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              disabled={uploading}
              style={[styles.chip, mode === item && styles.activeChip]}
              onPress={() => {
                setMode(item);
                if (item !== "calendar" && item !== "list")
                  setWidgetConfig(null);
              }}
            >
              <Text
                style={mode === item ? styles.activeChipText : styles.chipText}
              >
                {
                  {
                    page: "マイページ",
                    list: "一覧",
                    calendar: "カレンダー",
                    cards: "カード",
                  }[item]
                }
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {mode === "notes" ? (
        <Notes
          key={snapshot.user.id}
          snapshot={snapshot}
          enabled={focused && workspace.online && !workspace.authInvalid}
          editable={workspace.editable}
          projectId={project?.id}
          onRefresh={async () => {
            await workspace.refresh(true);
          }}
        />
      ) : mode === "history" ? (
        <CompletedTaskHistory
          key={`${snapshot.user.id}:${snapshot.projects
            .map((p) => p.id)
            .sort()
            .join(",")}:${project?.id ?? ""}`}
          snapshot={snapshot}
          projectId={project?.id ?? null}
          enabled={focused && workspace.online && !workspace.authInvalid}
          renderTask={(task) => (
            <TaskRow
              task={task}
              projectColor={
                snapshot.projects.find((p) => p.id === task.projectId)?.color ??
                colors.primary
              }
              card={false}
            />
          )}
        />
      ) : (
        <ScrollView
          style={styles.content}
          contentContainerStyle={{ paddingBottom: 90 }}
        >
          {widgetConfig && (
            <View style={styles.widgetScope}>
              <Text style={styles.sectionTitle}>{widgetTitle}</Text>
              <Text style={styles.muted}>ウィジェットと同じ条件のタスク</Text>
            </View>
          )}
          {mode === "page" && (
            <View style={styles.overview}>
              {snapshot.layout.summaryCards.map((card) => (
                <Pressable
                  key={card}
                  accessibilityRole="button"
                  accessibilityLabel={`${SUMMARY_LABELS[card]}の詳細を見る`}
                  onPress={() => setSummaryCard(card)}
                  style={[
                    styles.overviewCard,
                    {
                      backgroundColor: {
                        all: colors.sky,
                        today: colors.peach,
                        completed: colors.mint,
                        progress: colors.lemon,
                        upcoming: colors.secondary,
                        overdue: colors.peach,
                      }[card],
                    },
                  ]}
                >
                  <Text style={styles.overviewLabel}>
                    {SUMMARY_LABELS[card]}
                  </Text>
                  <Text style={styles.overviewValue}>
                    {summary[card]}
                    {card === "progress" ? "%" : ""}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
          {mode === "page" && (
            <>
              <View style={styles.pageHeading}>
                <Text style={styles.sectionTitle}>あなたのページ</Text>
                {snapshot.layout.views.length < 12 && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={!workspace.editable}
                    onPress={() =>
                      router.push({
                        pathname: "/view/[id]",
                        params: {
                          id: "new",
                          projectId: project?.id,
                          mine:
                            widgetConfig?.kind === "mine" ? "true" : undefined,
                        },
                      })
                    }
                  >
                    <Text
                      style={[
                        styles.link,
                        !workspace.editable && styles.disabled,
                      ]}
                    >
                      ＋ ビューを追加
                    </Text>
                  </Pressable>
                )}
              </View>
              {pendingMove && (
                <Pressable
                  accessibilityRole="button"
                  disabled={!workspace.editable || layoutBusy}
                  onPress={retryMove}
                  style={styles.retryMove}
                >
                  <Text style={styles.link}>並び替えを再適用</Text>
                </Pressable>
              )}
              {snapshot.truncated && (
                <Text style={styles.error}>
                  タスクの取得上限に達しています。Web版で全件を確認してください。
                </Text>
              )}
              {snapshot.layout.views.map((layoutView, index) => (
                <TaskView
                  key={layoutView.id}
                  view={viewForScope(layoutView, {
                    projectId: project?.id,
                    mine: widgetConfig?.kind === "mine",
                  })}
                  snapshot={snapshot}
                  index={index}
                  count={snapshot.layout.views.length}
                  editable={workspace.editable && !layoutBusy}
                  onConfigure={() =>
                    router.push({
                      pathname: "/view/[id]",
                      params: {
                        id: layoutView.id,
                        projectId: project?.id,
                        mine:
                          widgetConfig?.kind === "mine" ? "true" : undefined,
                      },
                    })
                  }
                  onMove={(offset) => moveView(index, offset)}
                  onDay={(date, view) => setCalendarDay({ date, view })}
                  renderTask={(task, card) => (
                    <TaskRow
                      task={task}
                      card={card}
                      projectColor={
                        snapshot.projects.find(
                          (project) => project.id === task.projectId,
                        )?.color ?? colors.foreground
                      }
                    />
                  )}
                />
              ))}
            </>
          )}
          {mode === "calendar" && (
            <View style={styles.calendar}>
              <View style={styles.monthHeader}>
                <Pressable
                  onPress={() => {
                    setMonth(shiftMonth(month, -1));
                    setSelectedDay(null);
                  }}
                >
                  <Text style={styles.link}>‹ 前月</Text>
                </Pressable>
                <Text style={styles.sectionTitle}>
                  {month.replace("-", "年")}月
                </Text>
                <Pressable
                  onPress={() => {
                    setMonth(shiftMonth(month, 1));
                    setSelectedDay(null);
                  }}
                >
                  <Text style={styles.link}>翌月 ›</Text>
                </Pressable>
              </View>
              {monthError && <Text style={styles.error}>{monthError}</Text>}
              <View style={styles.weekdays}>
                {["月", "火", "水", "木", "金", "土", "日"].map((day) => (
                  <Text key={day} style={styles.weekday}>
                    {day}
                  </Text>
                ))}
              </View>
              <View style={styles.calendarGrid}>
                {calendar.map((day) => (
                  <Pressable
                    key={day.date}
                    onPress={() => {
                      if (widgetConfig?.kind === "calendar") {
                        router.push({
                          pathname: "/calendar-day",
                          params: {
                            date: day.date,
                            slot: String(widgetConfig.slot),
                          },
                        });
                      } else {
                        setSelectedDay(day.date);
                        setCalendarDay({ date: day.date, view });
                      }
                    }}
                    style={[
                      styles.calendarDay,
                      selectedDay === day.date && styles.selectedDay,
                    ]}
                  >
                    <Text
                      style={[styles.dayNumber, !day.inMonth && styles.faded]}
                    >
                      {Number(day.date.slice(-2))}
                    </Text>
                    {(monthResult?.key ===
                    `${workspace.userId}:${widgetConfig?.slot}:${month}`
                      ? (monthResult.counts[day.date] ?? 0) > 0
                      : day.tasks.length > 0) && (
                      <View style={styles.calendarDot} />
                    )}
                  </Pressable>
                ))}
              </View>
              <Text style={styles.sectionTitle}>
                {selectedDay ?? "日付を選択してください"}
              </Text>
              {selectedDay &&
                tasks
                  .filter(
                    (task) =>
                      (task.dueDate ??
                        (task.dueAt ? tokyoDate(task.dueAt) : null)) ===
                      selectedDay,
                  )
                  .map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      projectColor={
                        snapshot.projects.find((p) => p.id === task.projectId)
                          ?.color ?? colors.foreground
                      }
                      card={false}
                    />
                  ))}
            </View>
          )}
          {(mode === "list" || mode === "cards") && (
            <>
              <Text style={styles.sectionTitle}>
                {project?.name ?? "すべてのタスク"}{" "}
                <Text style={styles.muted}>{tasks.length}</Text>
              </Text>
              {tasks.length === 0 && (
                <Text style={styles.empty}>表示するタスクはありません。</Text>
              )}
              {tasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  projectColor={
                    snapshot.projects.find((p) => p.id === task.projectId)
                      ?.color ?? colors.foreground
                  }
                  card={mode === "cards"}
                />
              ))}
            </>
          )}
          {mode === "chat" && !visibleProject && (
            <View style={styles.chatPicker}>
              <Text style={styles.sectionTitle}>プロジェクトのチャット</Text>
              <Text style={styles.muted}>
                会話を開くプロジェクトを選んでください。
              </Text>
              {!snapshot.projects.length && (
                <Text style={styles.empty}>
                  参加しているプロジェクトはありません。
                </Text>
              )}
              {snapshot.projects.map((item) => {
                const unread = snapshot.chatStates?.[item.id]?.unread ?? 0;
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name}のチャット${unread ? `、未読${unread}件` : ""}`}
                    style={styles.chatProject}
                    onPress={() => setSelectedProject(item.id)}
                  >
                    <View
                      style={[styles.dot, { backgroundColor: item.color }]}
                    />
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={styles.taskTitle}>
                        {item.emoji ? `${item.emoji} ` : ""}
                        {item.name}
                      </Text>
                      {Boolean(item.description) && (
                        <Text style={styles.muted} numberOfLines={2}>
                          {item.description}
                        </Text>
                      )}
                    </View>
                    {unread > 0 && (
                      <Text style={styles.unreadBadge}>{unread}</Text>
                    )}
                    <Text style={styles.chevron}>›</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {mode === "chat" && visibleProject && (
            <>
              <Pressable
                accessibilityRole="button"
                style={styles.chatBack}
                disabled={uploading}
                onPress={() => setSelectedProject(null)}
              >
                <Text style={styles.link}>‹ プロジェクトを選び直す</Text>
              </Pressable>
              <Text style={styles.sectionTitle}>
                {visibleProject?.name ?? "プロジェクトを選択"}の会話
              </Text>
              {chat.loading && (
                <ActivityIndicator accessibilityLabel="チャットを読み込み中" />
              )}
              {chat.error && (
                <View>
                  <Text accessibilityRole="alert" style={styles.error}>
                    {chat.error}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.chatBack}
                    onPress={chat.retry}
                  >
                    <Text style={styles.link}>
                      チャットの読み込み・既読を再試行
                    </Text>
                  </Pressable>
                </View>
              )}
              <View style={styles.chatSearch}>
                <TextInput
                  style={styles.chatSearchInput}
                  value={chatSearchText}
                  onChangeText={(value) =>
                    visibleProject &&
                    setChatSearchDraft({ projectId: visibleProject.id, value })
                  }
                  placeholder="本文を検索（2文字以上）"
                  maxLength={100}
                  returnKeyType="search"
                  onSubmitEditing={() => void searchChat()}
                  editable={workspace.online && !chatSearching}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={
                    !workspace.online ||
                    chatSearching ||
                    chatSearchText.trim().length < 2
                  }
                  onPress={() => void searchChat()}
                  style={styles.chatSearchButton}
                >
                  <Text style={styles.link}>
                    {chatSearching ? "検索中…" : "検索"}
                  </Text>
                </Pressable>
              </View>
              {activeChatSearch && (
                <View style={styles.chatSearchSummary}>
                  <Text style={[styles.meta, styles.chatSearchCount]}>
                    「{activeChatSearch.query}」
                    {activeChatSearch.messages.length}件
                    {activeChatSearch.truncated ? "（新しい順に50件まで）" : ""}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setChatSearchResult(null)}
                  >
                    <Text style={styles.link}>会話に戻る</Text>
                  </Pressable>
                </View>
              )}
              {visibleProject &&
                !activeChatSearch &&
                !noMoreMessages[visibleProject.id] && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={!workspace.online || loadingOlder}
                    onPress={() => void loadOlderMessages()}
                    style={styles.loadOlder}
                  >
                    <Text style={styles.link}>
                      {loadingOlder ? "読み込み中…" : "過去の投稿を読み込む"}
                    </Text>
                  </Pressable>
                )}
              {shownMessages.length === 0 && (
                <Text style={styles.empty}>
                  {activeChatSearch
                    ? "一致する投稿はありません。"
                    : workspace.editable
                      ? "まだ投稿はありません。"
                      : "チャットはオフライン保存されません。接続後に表示します。"}
                </Text>
              )}
              {shownMessages.map((message) => (
                <View
                  key={message.id}
                  style={[
                    styles.message,
                    message.authorId === snapshot.user.id
                      ? styles.myMessage
                      : styles.otherMessage,
                  ]}
                >
                  <View style={styles.messageAuthorRow}>
                    <Avatar
                      person={snapshot.people.find(
                        (person) => person.id === message.authorId,
                      )}
                      size={24}
                    />
                    <Text style={styles.messageAuthor}>
                      {snapshot.people.find(
                        (person) => person.id === message.authorId,
                      )?.name ?? "メンバー"}
                    </Text>
                  </View>
                  <Text style={styles.messageBody}>{message.body}</Text>
                  {snapshot.attachments
                    .filter(
                      (file) =>
                        file.targetType === "message" &&
                        file.targetId === message.id,
                    )
                    .map((file) => (
                      <Pressable
                        key={file.id}
                        accessibilityRole="button"
                        onPress={() => void openAttachment(file)}
                        style={styles.messageFile}
                      >
                        <Text style={styles.link} numberOfLines={1}>
                          📎 {file.name}
                        </Text>
                      </Pressable>
                    ))}
                  <View style={styles.messageFooter}>
                    <Text style={styles.meta}>
                      {new Date(message.createdAt).toLocaleString("ja-JP")}
                    </Text>
                    {message.taskId ? (
                      <Pressable
                        onPress={() =>
                          router.push({
                            pathname: "/task/[id]",
                            params: { id: message.taskId ?? "" },
                          })
                        }
                      >
                        <Text style={styles.link}>タスクを見る</Text>
                      </Pressable>
                    ) : (
                      workspace.editable && (
                        <Pressable
                          onPress={() =>
                            router.push({
                              pathname: "/task/[id]",
                              params: {
                                id: "new",
                                projectId: message.projectId,
                                sourceMessageId: message.id,
                              },
                            })
                          }
                        >
                          <Text style={styles.link}>タスクにする</Text>
                        </Pressable>
                      )
                    )}
                  </View>
                </View>
              ))}
            </>
          )}
        </ScrollView>
      )}
      {mode === "notes" ? null : mode === "chat" ? (
        visibleProject && (
          <View style={styles.composer}>
            <View style={styles.composerTools}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {snapshot.people
                  .filter((person) => person.projectId === visibleProject?.id)
                  .map((person) => (
                    <Pressable
                      key={person.id}
                      accessibilityRole="button"
                      disabled={!workspace.editable || !visibleProject || busy}
                      onPress={() => addMention(person)}
                      style={styles.mentionChip}
                    >
                      <Text style={styles.mentionText}>@{person.name}</Text>
                    </Pressable>
                  ))}
              </ScrollView>
              {visibleProject && (
                <AttachmentField
                  key={visibleProject.id}
                  projectId={visibleProject.id}
                  files={chatDraft.files}
                  onChange={(files) =>
                    updateChatDraft(visibleProject.id, { files })
                  }
                  disabled={!workspace.editable || busy}
                  onBusy={setUploading}
                />
              )}
              <Text style={styles.retentionHint}>
                チャットの添付は投稿から7日間保存します。
              </Text>
            </View>
            <TextInput
              style={styles.composerInput}
              value={chatDraft.body}
              onChangeText={(body) =>
                visibleProject && updateChatDraft(visibleProject.id, { body })
              }
              editable={workspace.editable && Boolean(visibleProject) && !busy}
              placeholder="メッセージを書く"
              multiline
              maxLength={10000}
            />
            <Pressable
              onPress={() => void sendMessage()}
              disabled={
                !workspace.editable ||
                !visibleProject ||
                (!chatDraft.body.trim() && !chatDraft.files.length) ||
                uploading ||
                busy
              }
              style={[
                styles.sendButton,
                (!workspace.editable ||
                  !visibleProject ||
                  (!chatDraft.body.trim() && !chatDraft.files.length) ||
                  uploading ||
                  busy) &&
                  styles.disabled,
              ]}
            >
              <Text style={styles.primaryText}>送信</Text>
            </Pressable>
          </View>
        )
      ) : (
        <Pressable
          accessibilityRole="button"
          disabled={!workspace.editable || !visibleProject}
          onPress={() =>
            visibleProject &&
            router.push({
              pathname: "/task/[id]",
              params: { id: "new", projectId: visibleProject.id },
            })
          }
          style={[
            styles.addButton,
            (!workspace.editable || !visibleProject) && styles.disabled,
          ]}
        >
          <Text style={styles.primaryText}>＋ タスクを追加</Text>
        </Pressable>
      )}
      {summaryCard && (
        <TaskCollectionSheet
          key={`summary:${snapshot.user.id}:${project?.id ?? "all"}:${summaryCard}`}
          card={summaryCard}
          projectId={project?.id}
          onClose={() => setSummaryCard(null)}
        />
      )}
      {calendarDay && (
        <TaskCollectionSheet
          key={`day:${snapshot.user.id}:${project?.id ?? "all"}:${calendarDay.date}:${calendarDay.view?.id ?? ""}`}
          date={calendarDay.date}
          view={calendarDay.view}
          projectId={project?.id}
          onClose={() => setCalendarDay(null)}
          onAdd={() => {
            const selected = calendarDay.view
              ? viewSelections(calendarDay.view).projectIds
              : [];
            const projectId =
              project?.id ??
              (selected.length === 1 ? selected[0] : snapshot.projects[0]?.id);
            if (!projectId) return;
            setCalendarDay(null);
            router.push({
              pathname: "/task/[id]",
              params: { id: "new", projectId, dueDate: calendarDay.date },
            });
          }}
        />
      )}
      <ModalSheet
        title="通知"
        visible={showNotifications}
        onClose={() => setShowNotifications(false)}
      >
        <ScrollView
          style={styles.notificationContent}
          contentContainerStyle={{ padding: 16 }}
        >
          {!snapshot.notifications.length && (
            <Text style={styles.empty}>通知はありません。</Text>
          )}
          {snapshot.notifications.map((item) => (
            <View key={item.id} style={styles.message}>
              <Text style={styles.taskTitle}>
                {item.readAt ? "" : "● "}
                {item.title}
              </Text>
              <Text style={styles.meta}>
                {
                  {
                    assignment: "担当タスク",
                    mention: "メンション",
                    due: "期限",
                  }[item.kind]
                }{" "}
                · {new Date(item.createdAt).toLocaleString("ja-JP")}
              </Text>
              <View style={styles.messageFooter}>
                {!item.readAt && workspace.editable && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void readNotification(item.id)}
                  >
                    <Text style={styles.link}>既読にする</Text>
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void openNotification(item)}
                >
                  <Text style={styles.link}>開く</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </ScrollView>
        {unreadCount > 0 && workspace.editable && (
          <Pressable
            style={styles.addButton}
            accessibilityRole="button"
            onPress={() => void readNotification()}
          >
            <Text style={styles.primaryText}>すべて既読にする</Text>
          </Pressable>
        )}
      </ModalSheet>
      <ModalSheet
        title="設定とアカウント"
        visible={showSettings}
        onClose={() => setShowSettings(false)}
      >
        {showSettings && (
          <ProfileSettings
            key={snapshot.user.id}
            snapshot={snapshot}
            editable={workspace.editable}
            onRefresh={() => workspace.refresh(true)}
            onLogout={logout}
          />
        )}
      </ModalSheet>
    </SafeAreaView>
  );
}

function shiftMonth(month: string, offset: number) {
  const [year, number] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, number - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    widgetScope: {
      marginBottom: 16,
      padding: 14,
      borderRadius: 16,
      backgroundColor: colors.secondary,
    },
    weekdays: {
      flexDirection: "row",
      backgroundColor: colors.muted,
      borderTopLeftRadius: 10,
      borderTopRightRadius: 10,
    },
    weekday: {
      width: "14.28%",
      paddingVertical: 10,
      textAlign: "center",
      fontSize: 11,
      color: colors.mutedForeground,
    },
    overview: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
      marginBottom: 12,
    },
    overviewCard: { width: "48%", borderRadius: 18, padding: 16, gap: 5 },
    overviewLabel: { color: colors.foreground, fontSize: 11 },
    overviewValue: {
      color: colors.foreground,
      fontSize: 25,
      fontWeight: "800",
    },
    page: { flex: 1, backgroundColor: colors.background },
    center: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      padding: 28,
      gap: 16,
      backgroundColor: colors.background,
    },
    brandIcon: {
      width: 64,
      height: 64,
      borderRadius: 18,
      backgroundColor: colors.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    brandGlyph: { color: colors.primary, fontSize: 24, fontWeight: "800" },
    brand: { fontSize: 24, fontWeight: "800", color: colors.foreground },
    loginHeadline: {
      fontSize: 21,
      fontWeight: "700",
      color: colors.foreground,
      textAlign: "center",
    },
    muted: { fontSize: 12, color: colors.mutedForeground },
    error: {
      color: colors.destructive,
      paddingHorizontal: 20,
      paddingVertical: 6,
    },
    primaryButton: {
      backgroundColor: colors.primary,
      paddingHorizontal: 24,
      paddingVertical: 13,
      borderRadius: 11,
    },
    primaryText: {
      color: colors.primaryForeground,
      fontWeight: "700",
      textAlign: "center",
    },
    disabled: { opacity: 0.45 },
    link: { color: colors.primary, fontWeight: "700", fontSize: 13 },
    header: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 14,
      backgroundColor: colors.sidebar,
    },
    notificationTrigger: { paddingHorizontal: 20, paddingBottom: 8 },
    notificationContent: { flexShrink: 1 },
    accountButton: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      minHeight: 44,
      padding: 4,
    },
    chatPicker: { gap: 12 },
    chatProject: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      padding: 16,
      minHeight: 64,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    unreadBadge: {
      color: colors.primaryForeground,
      backgroundColor: colors.primary,
      borderRadius: 12,
      minWidth: 24,
      textAlign: "center",
      padding: 4,
      fontSize: 12,
      fontWeight: "700",
    },
    chatBack: { minHeight: 44, justifyContent: "center", paddingVertical: 10 },
    messageAuthorRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    sync: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      backgroundColor: colors.mint,
      paddingHorizontal: 20,
      paddingVertical: 9,
    },
    offline: { backgroundColor: colors.lemon },
    syncText: { color: colors.foreground, fontSize: 11, flex: 1 },
    projectScroll: { flexGrow: 0 },
    chips: { paddingHorizontal: 16, paddingVertical: 14, gap: 8 },
    chip: {
      flexDirection: "row",
      gap: 6,
      alignItems: "center",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 20,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    activeChip: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chipText: { color: colors.foreground, fontSize: 12 },
    activeChipText: {
      color: colors.primaryForeground,
      fontSize: 12,
      fontWeight: "700",
    },
    dot: { width: 9, height: 9, borderRadius: 5 },
    tabs: {
      flexDirection: "row",
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      paddingHorizontal: 10,
    },
    tab: { flex: 1, paddingVertical: 12, alignItems: "center" },
    activeTab: {
      borderBottomWidth: 3,
      borderBottomColor: colors.primary,
      backgroundColor: colors.secondary,
      borderTopLeftRadius: 12,
      borderTopRightRadius: 12,
    },
    tabText: { color: colors.mutedForeground, fontSize: 12 },
    activeTabText: { color: colors.foreground, fontWeight: "700" },
    content: { flex: 1, paddingHorizontal: 16, paddingTop: 14 },
    pageHeading: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    retryMove: {
      padding: 12,
      marginBottom: 12,
      borderRadius: 8,
      backgroundColor: colors.secondary,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: "700",
      color: colors.foreground,
      marginVertical: 12,
    },
    empty: {
      color: colors.mutedForeground,
      textAlign: "center",
      paddingVertical: 36,
    },
    task: {
      flexDirection: "row",
      gap: 11,
      alignItems: "center",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 13,
      marginBottom: 7,
    },
    card: {
      minHeight: 110,
      alignItems: "flex-start",
      padding: 16,
      marginBottom: 12,
    },
    projectMark: { width: 5, height: 29, borderRadius: 3 },
    taskTitle: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    description: { color: colors.mutedForeground, fontSize: 12, marginTop: 7 },
    meta: { color: colors.mutedForeground, fontSize: 11, marginTop: 5 },
    chevron: { color: colors.mutedForeground, fontSize: 24 },
    calendar: {
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    monthHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
    },
    calendarGrid: { flexDirection: "row", flexWrap: "wrap", marginBottom: 10 },
    calendarDay: {
      width: "14.28%",
      height: 54,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 0.5,
      borderColor: colors.border,
    },
    selectedDay: { backgroundColor: colors.mint },
    dayNumber: { color: colors.foreground, fontSize: 12 },
    faded: { color: colors.faded },
    calendarDot: {
      width: 5,
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.primary,
      marginTop: 5,
    },
    message: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
      padding: 14,
      marginBottom: 10,
      maxWidth: "88%",
    },
    myMessage: {
      alignSelf: "flex-end",
      backgroundColor: colors.mint,
      borderTopRightRadius: 5,
    },
    otherMessage: {
      alignSelf: "flex-start",
      backgroundColor: colors.card,
      borderTopLeftRadius: 5,
    },
    messageAuthor: {
      color: colors.foreground,
      fontWeight: "700",
      fontSize: 12,
    },
    messageBody: {
      color: colors.foreground,
      fontSize: 14,
      lineHeight: 21,
      marginTop: 7,
    },
    messageFile: { paddingVertical: 7 },
    loadOlder: { alignItems: "center", paddingVertical: 10 },
    chatSearch: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      marginBottom: 10,
    },
    chatSearchInput: {
      flex: 1,
      minWidth: 0,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      backgroundColor: colors.card,
      color: colors.foreground,
    },
    chatSearchButton: { padding: 8 },
    chatSearchSummary: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      marginBottom: 8,
    },
    chatSearchCount: { flex: 1 },
    messageFooter: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginTop: 8,
    },
    composer: {
      gap: 8,
      padding: 12,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      backgroundColor: colors.card,
    },
    composerTools: { gap: 4 },
    mentionChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      marginRight: 6,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
    },
    mentionText: { color: colors.foreground, fontSize: 11 },
    retentionHint: { color: colors.mutedForeground, fontSize: 11 },
    composerInput: {
      minHeight: 42,
      maxHeight: 110,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 9,
      padding: 9,
      color: colors.foreground,
    },
    sendButton: {
      backgroundColor: colors.primary,
      borderRadius: 9,
      paddingHorizontal: 20,
      paddingVertical: 10,
      alignSelf: "flex-end",
      justifyContent: "center",
    },
    addButton: {
      alignSelf: "center",
      backgroundColor: colors.primary,
      borderRadius: 24,
      paddingHorizontal: 20,
      paddingVertical: 12,
      marginBottom: 14,
    },
  });
