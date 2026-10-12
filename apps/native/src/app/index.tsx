import type { WidgetSlot } from "@taskroom/api/mobile";
import {
  type Attachment,
  DEFAULT_LAYOUT,
  filterTasks,
  isTaskVisible,
  type Layout,
  type Message,
  type Notification,
  type Status,
  type SummaryCard,
  summarizeTasks,
  type Task,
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
  Image,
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
import { BottomNavigation } from "../components/BottomNavigation";
import { CompletedTaskHistory } from "../components/CompletedTaskHistory";
import {
  DragHandle,
  DragScrollView,
  DragTargetView,
  MobileDragProvider,
} from "../components/MobileDrag";
import { ModalSheet } from "../components/ModalSheet";
import { MonthCalendar } from "../components/MonthCalendar";
import { Notes } from "../components/Notes";
import { ProfileSettings } from "../components/ProfileSettings";
import { ProjectSelector } from "../components/ProjectSelector";
import {
  SUMMARY_LABELS,
  TaskCollectionSheet,
} from "../components/TaskCollectionSheet";
import { TaskItem as TaskRow } from "../components/TaskItem";
import { TaskView } from "../components/TaskView";
import { api, errorMessage } from "../lib/api";
import { shareAttachment, type UploadedFile } from "../lib/attachments";
import { authClient } from "../lib/auth";
import { mergeChatMessages, useChatRead } from "../lib/chat-read";
import { type HomeMode, parseHomeLink, tasksForWidget } from "../lib/home-link";
import { hasMention, mentionToken } from "../lib/mentions";
import {
  applyLayoutMove,
  dropPlacement,
  type LayoutMove,
} from "../lib/mobile-drag";
import { operationFor, type PendingOperation } from "../lib/operation";
import { disablePush, enablePush, isPushEnabled } from "../lib/push";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { fetchWidgetMonth } from "../lib/widget-calendar-api";
import { useWorkspace } from "../lib/workspace";

type ViewMode = HomeMode;
interface ChatDraft {
  body: string;
  mentions: { id: string; token: string }[];
  files: UploadedFile[];
}
const emptyChatDraft: ChatDraft = { body: "", mentions: [], files: [] };

export default function HomeRoute() {
  const { userId } = useWorkspace();
  return (
    <MobileDragProvider key={userId ?? "anonymous"}>
      <HomeScreen />
    </MobileDragProvider>
  );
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
  const serverSnapshot = workspace.data;
  const [layoutPreview, setLayoutPreview] = useState<{
    layout: Layout;
    version: number;
  } | null>(null);
  const [taskPreviews, setTaskPreviews] = useState<
    Record<string, Pick<Task, "status" | "version" | "completedAt">>
  >({});
  const [movingTasks, setMovingTasks] = useState<Set<string>>(() => new Set());
  const taskWrites = useRef(new Set<string>());
  const pendingTaskMoves = useRef<Record<string, PendingOperation>>({});
  const snapshot = useMemo(
    () =>
      serverSnapshot
        ? {
            ...serverSnapshot,
            layoutVersion: Math.max(
              serverSnapshot.layoutVersion,
              layoutPreview?.version ?? 0,
            ),
            layout:
              layoutPreview &&
              layoutPreview.version > serverSnapshot.layoutVersion
                ? layoutPreview.layout
                : serverSnapshot.layout,
            tasks: serverSnapshot.tasks.map((task) => {
              const preview = taskPreviews[task.id];
              return preview && preview.version > task.version
                ? { ...task, ...preview }
                : task;
            }),
          }
        : null,
    [serverSnapshot, layoutPreview, taskPreviews],
  );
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
  const [pendingMove, setPendingMove] = useState<LayoutMove | null>(null);
  const layoutWriting = useRef(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const pendingMessages = useRef<Record<string, PendingOperation>>({});
  const pendingLayout = useRef<PendingOperation | null>(null);
  const project = snapshot?.projects.find((p) => p.id === selectedProject);
  useEffect(() => {
    if (
      snapshot &&
      selectedProject &&
      !snapshot.projects.some((p) => p.id === selectedProject)
    ) {
      setSelectedProject(null);
      setSummaryCard(null);
      setCalendarDay(null);
      setSelectedDay(null);
      setWidgetConfig(null);
    }
  }, [snapshot, selectedProject]);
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
      : filterTasks(
          snapshot.tasks.filter((task) =>
            isTaskVisible(task, snapshot.layout.completedTaskVisibility),
          ),
          view,
          snapshot.user.id,
        )
    : [];
  const summary = {
    ...summarizeTasks(tasks),
    ...(project
      ? snapshot?.taskSummaries?.projects[project.id]?.all
      : snapshot?.taskSummaries?.all),
  };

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

  async function saveLayout(layout: Layout, move: LayoutMove) {
    if (!snapshot?.workspace || !workspace.editable || layoutWriting.current)
      return;
    layoutWriting.current = true;
    setLayoutBusy(true);
    setLayoutPreview({ layout, version: snapshot.layoutVersion + 1 });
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
      const result = await api.layout.save({
        ...input,
        platform: "mobile",
        summaryCardsVersion: 2,
        operationId: pendingLayout.current.id,
      });
      setLayoutPreview({ layout, version: result.version });
      pendingLayout.current = null;
      setPendingMove(null);
      await workspace.refresh(true);
    } catch (cause) {
      setLayoutPreview(null);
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
      layoutWriting.current = false;
      setLayoutBusy(false);
    }
  }

  function moveView(index: number, offset: -1 | 1) {
    if (!snapshot || !workspace.editable || layoutBusy) return;
    const item = snapshot.layout.views[index];
    const target = snapshot.layout.views[index + offset];
    if (!item || !target) return;
    reorderLayout({
      kind: "view",
      id: item.id,
      targetId: target.id,
      placement: offset < 0 ? "before" : "after",
    });
  }

  function reorderLayout(move: LayoutMove) {
    if (!snapshot || !workspace.editable || layoutWriting.current) return;
    const next = applyLayoutMove(snapshot.layout, move);
    if (next) void saveLayout(next, move);
  }

  function retryMove() {
    if (!snapshot || !pendingMove) return;
    if (!applyLayoutMove(snapshot.layout, pendingMove)) {
      setPendingMove(null);
      Alert.alert(
        "並び替えできません",
        "最新のページでビューの位置を確認してください。",
      );
      return;
    }
    reorderLayout(pendingMove);
  }

  async function moveBoardTask(task: Task, status: Status) {
    if (
      !workspace.editable ||
      taskWrites.current.has(task.id) ||
      task.status === status
    )
      return;
    const input = { id: task.id, version: task.version, status };
    taskWrites.current.add(task.id);
    setMovingTasks(new Set(taskWrites.current));
    const preview = {
      status,
      version: task.version + 1,
      completedAt: status === "done" ? new Date().toISOString() : null,
    };
    setTaskPreviews((state) => ({ ...state, [task.id]: preview }));
    try {
      const operation = operationFor(
        pendingTaskMoves.current[task.id] ?? null,
        input,
        Crypto.randomUUID,
      );
      pendingTaskMoves.current[task.id] = operation;
      const result = await api.tasks.setStatus({
        ...input,
        operationId: operation.id,
      });
      delete pendingTaskMoves.current[task.id];
      setTaskPreviews((state) => ({
        ...state,
        [task.id]: { ...preview, version: result.version },
      }));
      await workspace.refresh(true);
    } catch (cause) {
      setTaskPreviews((state) => {
        const next = { ...state };
        delete next[task.id];
        return next;
      });
      Alert.alert("タスクを移動できませんでした", errorMessage(cause));
      await workspace.refresh(true);
    } finally {
      taskWrites.current.delete(task.id);
      setMovingTasks(new Set(taskWrites.current));
    }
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
    <SafeAreaView style={styles.page} edges={["top", "left", "right"]}>
      <View style={styles.header}>
        <View>
          <Image
            accessible
            source={require("../../assets/icon.png")}
            accessibilityLabel="コトセト"
            style={{ width: 44, height: 44, borderRadius: 12 }}
          />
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
      <ProjectSelector
        mode={mode}
        projects={snapshot.projects}
        selectedId={project?.id ?? null}
        disabled={uploading}
        canCreate={workspace.editable}
        onSelect={(id) => {
          setSelectedProject(id);
          setWidgetConfig(null);
          setWidgetTitle("");
          setMonthResult(null);
          setMonthError(null);
          setSelectedDay(null);
        }}
        onCreate={() =>
          router.push({ pathname: "/project/[id]", params: { id: "new" } })
        }
      />
      {project && (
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
        <DragScrollView
          style={styles.content}
          contentContainerStyle={{ paddingBottom: 20 }}
        >
          {widgetConfig && (
            <View style={styles.widgetScope}>
              <Text style={styles.sectionTitle}>{widgetTitle}</Text>
              <Text style={styles.muted}>ウィジェットと同じ条件のタスク</Text>
            </View>
          )}
          {mode === "page" && (
            <>
              <View style={styles.pageHeading}>
                <Text style={styles.sectionTitle}>タスクの概要</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push("/settings")}
                >
                  <Text style={styles.link}>カードの設定</Text>
                </Pressable>
              </View>
              <View style={styles.overview}>
                {snapshot.layout.summaryCards.map((card) => (
                  <DragTargetView
                    key={card}
                    style={styles.overviewSlot}
                    target={{
                      key: `summary:${card}`,
                      kind: "summary",
                      scope: "overview",
                      id: card,
                    }}
                    enabled={workspace.editable && !layoutBusy}
                    onDrop={(item, point, target) =>
                      reorderLayout({
                        kind: "summary",
                        id: item.id,
                        targetId: card,
                        placement: dropPlacement("summary", target.rect, point),
                      })
                    }
                  >
                    <DragHandle
                      item={{
                        key: `summary:${card}`,
                        kind: "summary",
                        scope: "overview",
                        id: card,
                        label: SUMMARY_LABELS[card],
                      }}
                      enabled={workspace.editable && !layoutBusy}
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
                            todo: colors.secondary,
                            in_progress: colors.lemon,
                            upcoming: colors.secondary,
                            overdue: colors.peach,
                          }[card],
                        },
                      ]}
                    >
                      <Text style={styles.overviewLabel}>
                        {SUMMARY_LABELS[card]}
                      </Text>
                      <Text style={styles.overviewValue}>{summary[card]}</Text>
                    </DragHandle>
                  </DragTargetView>
                ))}
              </View>
            </>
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
                  onReorder={reorderLayout}
                  onStatusMove={(task, status) =>
                    void moveBoardTask(task, status)
                  }
                  onDay={(date, view) => setCalendarDay({ date, view })}
                  renderTask={(task, card, dragItem) => (
                    <TaskRow
                      task={task}
                      card={card}
                      dragItem={dragItem}
                      interactionDisabled={movingTasks.has(task.id)}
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
              {monthError && <Text style={styles.error}>{monthError}</Text>}
              <MonthCalendar
                tasks={tasks}
                projects={snapshot.projects}
                month={month}
                selectedDay={selectedDay}
                counts={
                  monthResult?.key ===
                  `${workspace.userId}:${widgetConfig?.slot}:${month}`
                    ? monthResult.counts
                    : undefined
                }
                onMonth={(next) => {
                  setMonth(next);
                  setSelectedDay(null);
                }}
                onDay={(date) => {
                  if (widgetConfig?.kind === "calendar")
                    router.push({
                      pathname: "/calendar-day",
                      params: { date, slot: String(widgetConfig.slot) },
                    });
                  else {
                    setSelectedDay(date);
                    setCalendarDay({ date, view });
                  }
                }}
              />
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
                    setChatSearchDraft({
                      projectId: visibleProject.id,
                      value,
                    })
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
        </DragScrollView>
      )}
      {mode === "chat" && visibleProject && (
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
      )}
      <BottomNavigation
        mode={mode}
        unread={chatUnread}
        disabled={uploading}
        canAdd={workspace.editable && !busy && snapshot.projects.length > 0}
        onSelect={(section) => {
          setMode(section);
          setWidgetConfig(null);
          if (section === "chat") setSelectedProject(null);
        }}
        onAdd={() => {
          const projectId = project?.id ?? snapshot.projects[0]?.id;
          if (workspace.editable && !busy && !uploading && projectId)
            router.push({
              pathname: "/task/[id]",
              params: { id: "new", projectId },
            });
        }}
      />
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
                    completion: "タスクの完了",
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="表示設定を開く"
            onPress={() => {
              setShowSettings(false);
              router.push("/settings");
            }}
            style={styles.notificationTrigger}
          >
            <Text style={styles.link}>
              表示テーマ・完了タスク・概要カード ›
            </Text>
          </Pressable>
        )}
        {showSettings && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setShowSettings(false);
              router.push("/recurring-tasks");
            }}
            style={styles.notificationTrigger}
          >
            <Text style={styles.link}>定期タスクの管理 ›</Text>
          </Pressable>
        )}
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
    overviewSlot: { width: "48%" },
    overviewCard: { borderRadius: 18, padding: 16, gap: 5 },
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
    dot: { width: 9, height: 9, borderRadius: 5 },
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
