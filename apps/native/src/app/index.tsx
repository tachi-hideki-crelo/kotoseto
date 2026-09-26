import {
  DEFAULT_LAYOUT,
  filterTasks,
  PRIORITY_LABELS,
  STATUS_LABELS,
  type Task,
  tokyoDate,
  type ViewConfig,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useMemo, useRef, useState } from "react";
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
import { api, errorMessage } from "../lib/api";
import { authClient } from "../lib/auth";
import { monthGrid } from "../lib/calendar";
import { operationFor, type PendingOperation } from "../lib/operation";
import { useWorkspace } from "../lib/workspace";

const ink = "#26352e";
const muted = "#6d776f";
const border = "#e7e7e1";
type ViewMode = "list" | "calendar" | "cards" | "chat";

function TaskRow({
  task,
  projectColor,
  card,
}: {
  task: Task;
  projectColor: string;
  card: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() =>
        router.push({ pathname: "/task/[id]", params: { id: task.id } })
      }
      style={[styles.task, card && styles.card]}
    >
      <View style={[styles.projectMark, { backgroundColor: projectColor }]} />
      <View style={{ flex: 1 }}>
        <Text style={styles.taskTitle}>{task.title}</Text>
        {card && Boolean(task.description) && (
          <Text style={styles.description} numberOfLines={2}>
            {task.description}
          </Text>
        )}
        <Text style={styles.meta}>
          {STATUS_LABELS[task.status]} · {PRIORITY_LABELS[task.priority]}
          {task.dueDate || task.dueAt
            ? ` · ${task.dueDate ?? tokyoDate(task.dueAt ?? "")}`
            : ""}
        </Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

export default function HomeRoute() {
  const { userId } = useWorkspace();
  return <HomeScreen key={userId ?? "anonymous"} />;
}

function HomeScreen() {
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  const [busy, setBusy] = useState(false);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("list");
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const pendingMessage = useRef<PendingOperation | null>(null);
  const project = snapshot?.projects.find((p) => p.id === selectedProject);
  const visibleProject = project ?? snapshot?.projects[0] ?? null;
  const baseView = DEFAULT_LAYOUT.views[0];
  const view: ViewConfig = {
    ...baseView,
    type: mode === "chat" ? "list" : mode,
    projectId: project?.id ?? null,
  };
  const tasks = snapshot
    ? filterTasks(snapshot.tasks, view, snapshot.user.id)
    : [];
  const calendar = useMemo(() => monthGrid(tasks, month), [tasks, month]);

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
    if (!visibleProject || !workspace.editable || !draft.trim() || busy) return;
    setBusy(true);
    try {
      const input = {
        projectId: visibleProject.id,
        body: draft.trim(),
        mentions: [],
        attachmentIds: [],
      };
      pendingMessage.current = operationFor(
        pendingMessage.current,
        input,
        Crypto.randomUUID,
      );
      await api.messages.create({
        ...input,
        operationId: pendingMessage.current.id,
      });
      pendingMessage.current = null;
      setDraft("");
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
        <ActivityIndicator color={ink} />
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
    ? snapshot.messages.filter((m) => m.projectId === visibleProject.id)
    : [];
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>コトセト</Text>
          <Text style={styles.muted}>{snapshot.user.name} さん</Text>
        </View>
        <Pressable onPress={() => void logout()} accessibilityRole="button">
          <Text style={styles.link}>ログアウト</Text>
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
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.projectScroll}
        contentContainerStyle={styles.chips}
      >
        <Pressable
          onPress={() => setSelectedProject(null)}
          style={[styles.chip, !project && styles.activeChip]}
        >
          <Text style={!project ? styles.activeChipText : styles.chipText}>
            すべて
          </Text>
        </Pressable>
        {snapshot.projects.map((item) => (
          <Pressable
            key={item.id}
            onPress={() => setSelectedProject(item.id)}
            style={[styles.chip, project?.id === item.id && styles.activeChip]}
          >
            <View style={[styles.dot, { backgroundColor: item.color }]} />
            <Text
              style={
                project?.id === item.id
                  ? styles.activeChipText
                  : styles.chipText
              }
            >
              {item.name}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.tabs}>
        {(["list", "calendar", "cards", "chat"] as const).map((item) => (
          <Pressable
            key={item}
            onPress={() => setMode(item)}
            style={[styles.tab, mode === item && styles.activeTab]}
          >
            <Text
              style={[styles.tabText, mode === item && styles.activeTabText]}
            >
              {
                {
                  list: "一覧",
                  calendar: "カレンダー",
                  cards: "カード",
                  chat: "チャット",
                }[item]
              }
            </Text>
          </Pressable>
        ))}
      </View>
      <ScrollView
        style={styles.content}
        contentContainerStyle={{ paddingBottom: 90 }}
      >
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
            <View style={styles.calendarGrid}>
              {calendar.map((day) => (
                <Pressable
                  key={day.date}
                  onPress={() => setSelectedDay(day.date)}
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
                  {day.tasks.length > 0 && <View style={styles.calendarDot} />}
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
                        ?.color ?? ink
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
                    ?.color ?? ink
                }
                card={mode === "cards"}
              />
            ))}
          </>
        )}
        {mode === "chat" && (
          <>
            <Text style={styles.sectionTitle}>
              {visibleProject?.name ?? "プロジェクトを選択"}の会話
            </Text>
            {messages.length === 0 && (
              <Text style={styles.empty}>まだ投稿はありません。</Text>
            )}
            {messages.map((message) => (
              <View key={message.id} style={styles.message}>
                <Text style={styles.messageAuthor}>
                  {snapshot.people.find(
                    (person) => person.id === message.authorId,
                  )?.name ?? "メンバー"}
                </Text>
                <Text style={styles.messageBody}>{message.body}</Text>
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
      {mode === "chat" ? (
        <View style={styles.composer}>
          <TextInput
            style={styles.composerInput}
            value={draft}
            onChangeText={setDraft}
            editable={workspace.editable && Boolean(visibleProject)}
            placeholder="メッセージを書く"
            multiline
            maxLength={10000}
          />
          <Pressable
            onPress={() => void sendMessage()}
            disabled={
              !workspace.editable || !visibleProject || !draft.trim() || busy
            }
            style={[
              styles.sendButton,
              (!workspace.editable ||
                !visibleProject ||
                !draft.trim() ||
                busy) &&
                styles.disabled,
            ]}
          >
            <Text style={styles.primaryText}>送信</Text>
          </Pressable>
        </View>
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
    </SafeAreaView>
  );
}

function shiftMonth(month: string, offset: number) {
  const [year, number] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, number - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#fafaf8" },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 16,
    backgroundColor: "#fafaf8",
  },
  brandIcon: {
    width: 64,
    height: 64,
    borderRadius: 18,
    backgroundColor: ink,
    alignItems: "center",
    justifyContent: "center",
  },
  brandGlyph: { color: "#d3dfa6", fontSize: 24, fontWeight: "800" },
  brand: { fontSize: 24, fontWeight: "800", color: ink },
  loginHeadline: {
    fontSize: 21,
    fontWeight: "700",
    color: ink,
    textAlign: "center",
  },
  muted: { fontSize: 12, color: muted },
  error: { color: "#a33a38", paddingHorizontal: 20, paddingVertical: 6 },
  primaryButton: {
    backgroundColor: ink,
    paddingHorizontal: 24,
    paddingVertical: 13,
    borderRadius: 11,
  },
  primaryText: { color: "white", fontWeight: "700", textAlign: "center" },
  disabled: { opacity: 0.45 },
  link: { color: "#345c45", fontWeight: "700", fontSize: 13 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 14,
  },
  sync: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#e9f2e5",
    paddingHorizontal: 20,
    paddingVertical: 9,
  },
  offline: { backgroundColor: "#f7ebd7" },
  syncText: { color: ink, fontSize: 11, flex: 1 },
  projectScroll: { flexGrow: 0 },
  chips: { paddingHorizontal: 16, paddingVertical: 14, gap: 8 },
  chip: {
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    backgroundColor: "white",
    borderWidth: 1,
    borderColor: border,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  activeChip: { backgroundColor: ink, borderColor: ink },
  chipText: { color: ink, fontSize: 12 },
  activeChipText: { color: "white", fontSize: 12, fontWeight: "700" },
  dot: { width: 9, height: 9, borderRadius: 5 },
  tabs: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: border,
    paddingHorizontal: 10,
  },
  tab: { flex: 1, paddingVertical: 12, alignItems: "center" },
  activeTab: { borderBottomWidth: 2, borderBottomColor: ink },
  tabText: { color: muted, fontSize: 12 },
  activeTabText: { color: ink, fontWeight: "700" },
  content: { flex: 1, paddingHorizontal: 16, paddingTop: 14 },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: ink,
    marginVertical: 12,
  },
  empty: { color: muted, textAlign: "center", paddingVertical: 36 },
  task: {
    flexDirection: "row",
    gap: 11,
    alignItems: "center",
    backgroundColor: "white",
    borderWidth: 1,
    borderColor: border,
    borderRadius: 10,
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
  taskTitle: { color: ink, fontSize: 14, fontWeight: "600" },
  description: { color: muted, fontSize: 12, marginTop: 7 },
  meta: { color: muted, fontSize: 11, marginTop: 5 },
  chevron: { color: muted, fontSize: 24 },
  calendar: {
    backgroundColor: "white",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: border,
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
    borderColor: "#f4f4ef",
  },
  selectedDay: { backgroundColor: "#e9f2e5" },
  dayNumber: { color: ink, fontSize: 12 },
  faded: { color: "#bcc4bd" },
  calendarDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: "#62866b",
    marginTop: 5,
  },
  message: {
    backgroundColor: "white",
    borderWidth: 1,
    borderColor: border,
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
  },
  messageAuthor: { color: ink, fontWeight: "700", fontSize: 12 },
  messageBody: { color: ink, fontSize: 14, lineHeight: 21, marginTop: 7 },
  messageFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 8,
  },
  composer: {
    flexDirection: "row",
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: border,
    backgroundColor: "white",
  },
  composerInput: {
    flex: 1,
    maxHeight: 110,
    borderWidth: 1,
    borderColor: border,
    borderRadius: 9,
    padding: 9,
    color: ink,
  },
  sendButton: {
    backgroundColor: ink,
    borderRadius: 9,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
  addButton: {
    alignSelf: "center",
    backgroundColor: ink,
    borderRadius: 24,
    paddingHorizontal: 20,
    paddingVertical: 12,
    marginBottom: 14,
  },
});
