import { holidayName, STATUS_LABELS } from "@taskroom/shared";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { errorMessage } from "../lib/api";
import { validCalendarDate } from "../lib/calendar-route";
import { ipadContentWidth } from "../lib/ipad-layout";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { fetchWidgetDay, type WidgetDayData } from "../lib/widget-calendar-api";
import { useWorkspace } from "../lib/workspace";

export default function CalendarDayRoute() {
  const { date, slot } = useLocalSearchParams<{
    date?: string;
    slot?: string;
  }>();
  const { userId } = useWorkspace();
  return (
    <CalendarDay
      key={`${userId}:${date}:${slot}`}
      date={date ?? ""}
      slot={Number(slot)}
    />
  );
}
function CalendarDay({ date, slot }: { date: string; slot: number }) {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const [data, setData] = useState<WidgetDayData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const generation = useRef(0);
  const valid =
    validCalendarDate(date) && Number.isInteger(slot) && slot >= 1 && slot <= 4;
  const holiday = valid ? holidayName(date) : null;
  const load = useCallback(async () => {
    if (
      !valid ||
      !workspace.userId ||
      workspace.authInvalid ||
      !workspace.online
    )
      return;
    const current = ++generation.current;
    setLoading(true);
    try {
      const next = await fetchWidgetDay(slot, date);
      if (current !== generation.current) return;
      setData(next);
      setError(null);
      if (next.config.projectId) setProjectId(next.config.projectId);
    } catch (cause) {
      if (current === generation.current) setError(errorMessage(cause));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [
    date,
    slot,
    valid,
    workspace.userId,
    workspace.authInvalid,
    workspace.online,
  ]);
  useFocusEffect(
    useCallback(() => {
      void load();
      return () => {
        generation.current++;
      };
    }, [load]),
  );
  async function more() {
    if (!data?.nextCursor || loading) return;
    const current = generation.current;
    setLoading(true);
    try {
      const next = await fetchWidgetDay(slot, date, data.nextCursor);
      if (current !== generation.current) return;
      setData({
        ...next,
        tasks: [
          ...data.tasks,
          ...next.tasks.filter(
            (task) => !data.tasks.some((old) => old.id === task.id),
          ),
        ],
      });
      setError(null);
    } catch (cause) {
      if (current === generation.current) setError(errorMessage(cause));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  const projects = workspace.data?.projects ?? [];
  const selected = data?.config.projectId ?? projectId ?? projects[0]?.id;
  const canAdd =
    workspace.editable &&
    valid &&
    !!data &&
    projects.some((project) => project.id === selected);
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/")
          }
        >
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.title}>
          {valid ? date.replaceAll("-", "/") : "カレンダー"}
          {holiday ? `（${holiday}）` : ""}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void load()}
          disabled={loading}
        >
          <Text style={styles.link}>更新</Text>
        </Pressable>
      </View>
      {!workspace.userId || workspace.authInvalid ? (
        <View style={styles.body}>
          <Text style={styles.note}>
            ログインして、この日のタスクを確認してください。
          </Text>
          <Pressable onPress={() => router.push("/")}>
            <Text style={styles.link}>ログイン画面へ</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.body, ipadContentWidth(720)]}
        >
          <Text style={styles.heading}>この日のタスク</Text>
          {!valid && (
            <Text style={styles.error}>日付と表示枠を確認してください。</Text>
          )}
          {!workspace.online && (
            <Text style={styles.error}>
              インターネットに接続するとタスクを表示できます。
            </Text>
          )}
          {error && <Text style={styles.error}>{error}</Text>}
          {data?.tasks.map((task) => (
            <Pressable
              key={task.id}
              style={styles.task}
              accessibilityRole="button"
              onPress={() =>
                router.push({ pathname: "/task/[id]", params: { id: task.id } })
              }
            >
              <Text style={styles.taskTitle}>{task.title}</Text>
              <Text style={styles.note}>
                {
                  projects.find((project) => project.id === task.projectId)
                    ?.name
                }{" "}
                · {STATUS_LABELS[task.status]}
              </Text>
            </Pressable>
          ))}
          {data && !data.tasks.length && (
            <Text style={styles.note}>この日のタスクはありません。</Text>
          )}
          {loading && <ActivityIndicator color={colors.primary} />}
          {data?.nextCursor && (
            <Pressable
              style={styles.secondary}
              onPress={() => void more()}
              disabled={loading}
            >
              <Text style={styles.link}>もっと見る</Text>
            </Pressable>
          )}
          {data && !data.config.projectId && (
            <View style={styles.projects}>
              <Text style={styles.note}>追加先のプロジェクト</Text>
              {projects.map((project) => (
                <Pressable
                  key={project.id}
                  style={[
                    styles.choice,
                    selected === project.id && styles.selected,
                  ]}
                  onPress={() => setProjectId(project.id)}
                >
                  <Text style={styles.taskTitle}>{project.name}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <Pressable
            style={[styles.add, !canAdd && styles.disabled]}
            disabled={!canAdd}
            accessibilityRole="button"
            onPress={() =>
              router.push({
                pathname: "/task/[id]",
                params: {
                  id: "new",
                  projectId: selected,
                  dueDate: date,
                  ...(data?.config.assignee === "me"
                    ? { assigneeId: workspace.userId ?? undefined }
                    : {}),
                  ...(data?.config.priority !== "all"
                    ? { priority: data?.config.priority }
                    : {}),
                },
              })
            }
          >
            <Text style={styles.addText}>＋ この日にタスクを追加</Text>
          </Pressable>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      padding: 18,
    },
    title: { fontSize: 18, fontWeight: "700", color: colors.foreground },
    link: { color: colors.primary, fontSize: 15 },
    body: { padding: 20, gap: 16 },
    heading: { color: colors.foreground, fontWeight: "700", fontSize: 20 },
    note: { color: colors.mutedForeground, fontSize: 13, lineHeight: 20 },
    error: { color: colors.destructive, lineHeight: 22 },
    task: {
      padding: 16,
      backgroundColor: colors.card,
      borderRadius: 16,
      gap: 8,
      borderWidth: 1,
      borderColor: colors.border,
    },
    taskTitle: { color: colors.foreground, fontSize: 15 },
    projects: { gap: 8 },
    choice: {
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    selected: { backgroundColor: colors.accent },
    add: {
      padding: 16,
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 16,
    },
    addText: {
      color: colors.primaryForeground,
      fontWeight: "700",
      fontSize: 16,
    },
    disabled: { opacity: 0.5 },
    secondary: { padding: 12, alignItems: "center" },
  });
