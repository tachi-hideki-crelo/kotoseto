import type { WidgetSlot } from "@taskroom/api/mobile";
import { PRIORITY_LABELS } from "@taskroom/shared";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WidgetPreview } from "../components/WidgetPreview";
import { api, errorMessage } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { publishUserWidgets, requestAddWidget } from "../lib/widgets";
import { widgetDisplayData, widgetPayload } from "../lib/widgets-data";
import { useWorkspace } from "../lib/workspace";

type WidgetData = Awaited<ReturnType<typeof api.widgets.read>>;
const kinds: WidgetSlot["kind"][] = ["mine", "calendar", "project"];
const periods: WidgetSlot["period"][] = ["today", "week", "month", "all"];
const assignees: WidgetSlot["assignee"][] = ["me", "all", "unassigned"];
const priorities: WidgetSlot["priority"][] = [
  "all",
  "low",
  "medium",
  "high",
  "urgent",
  "none",
];
const labels = {
  mine: "自分のタスク",
  calendar: "カレンダー",
  project: "プロジェクト",
  today: "今日",
  week: "7日間",
  month: "今月",
  all: "すべて",
  me: "自分",
  unassigned: "担当なし",
};
function cycle<T>(options: readonly T[], current: T): T {
  return options[(options.indexOf(current) + 1) % options.length];
}

export default function WidgetsRoute() {
  const { styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const params = useLocalSearchParams<{ slot?: string }>();
  const [data, setData] = useState<WidgetData | null>(null);
  const [draft, setDraft] = useState<Record<number, WidgetSlot>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);
  const selected = Number(params.slot);

  const load = useCallback(async () => {
    if (!workspace.userId || workspace.authInvalid || !workspace.online) return;
    const currentGeneration = ++loadGeneration.current;
    try {
      const next = await api.widgets.read();
      if (currentGeneration !== loadGeneration.current) return;
      setData(next);
      setDraft(
        Object.fromEntries(
          next.slots.map((slot) => [
            slot.slot,
            {
              slot: slot.slot,
              kind: slot.kind,
              projectId: slot.projectId,
              assignee: slot.assignee,
              period: slot.period,
              priority: slot.priority,
            },
          ]),
        ),
      );
      setError(null);
    } catch (cause) {
      if (currentGeneration === loadGeneration.current)
        setError(errorMessage(cause));
    }
  }, [workspace.userId, workspace.authInvalid, workspace.online]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (workspace.userId && !workspace.authInvalid) return;
    loadGeneration.current += 1;
    setData(null);
    setDraft({});
    setError(null);
  }, [workspace.userId, workspace.authInvalid]);

  function change(slot: number, update: Partial<WidgetSlot>) {
    setDraft((current) => ({
      ...current,
      [slot]: { ...current[slot], ...update },
    }));
  }
  async function save(slot: number, addToHome = false) {
    if (!workspace.editable || busy || !workspace.userId) return;
    const currentGeneration = loadGeneration.current;
    setBusy(true);
    try {
      await api.widgets.configure(draft[slot]);
      if (currentGeneration !== loadGeneration.current) return;
      const next = await api.widgets.read();
      if (currentGeneration !== loadGeneration.current) return;
      setData(next);
      await publishUserWidgets(
        workspace.userId,
        widgetDisplayData(next, workspace.data?.projects ?? []),
      );
      if (currentGeneration !== loadGeneration.current) return;
      if (addToHome) {
        const supported = await requestAddWidget(slot);
        if (!supported)
          Alert.alert(
            "ウィジェット",
            `このホーム画面ではアプリからの追加に対応していません。ホーム画面のウィジェット一覧から「コトセト 表示枠${slot}」を追加してください。`,
          );
      } else Alert.alert("ウィジェット", "設定を保存しました");
    } catch (cause) {
      Alert.alert("ウィジェット", errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const displayData = data
    ? widgetDisplayData(data, workspace.data?.projects ?? [])
    : null;
  const previews = displayData ? widgetPayload(displayData).slots : [];

  if (!workspace.userId || workspace.authInvalid)
    return (
      <SafeAreaView style={[styles.page, styles.loginRequired]}>
        <Text style={styles.note}>
          再ログインしてウィジェットを同期してください。
        </Text>
        <Pressable
          accessibilityRole="button"
          style={styles.save}
          onPress={() => router.replace("/")}
        >
          <Text style={styles.saveText}>ログイン画面へ</Text>
        </Pressable>
      </SafeAreaView>
    );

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
        <Text style={styles.title}>ウィジェット</Text>
        <Pressable accessibilityRole="button" onPress={() => void load()}>
          <Text style={styles.link}>更新</Text>
        </Pressable>
      </View>
      {error && <Text style={styles.error}>{error}</Text>}
      {!data && !error && <ActivityIndicator />}
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.note}>
          表示枠を設定して保存すると、下のプレビューとホーム画面に反映されます。チェックでタスクを完了でき、カレンダーの矢印で月を切り替えられます。月の見出しを押すとアプリのカレンダーが開きます。
          {Platform.OS === "android" &&
            "「ホーム画面に追加」から、設定した内容を確認して追加できます。"}
        </Text>
        {Platform.OS === "android" && (
          <Text style={styles.note}>
            位置を移動するときは、長押ししたままドラッグしてください。指を離してサイズ変更の枠が出たら、枠外を押してからもう一度長押しして移動します。選択や移動の操作はホーム画面の仕様によって異なります。
          </Text>
        )}
        {displayData?.slots
          .slice()
          .sort(
            (a, b) => Number(b.slot === selected) - Number(a.slot === selected),
          )
          .map((slot) => {
            const value = draft[slot.slot];
            const preview = previews.find((item) => item.slot === slot.slot);
            if (!value) return null;
            const projectChoices = workspace.data?.projects ?? [];
            const allowedProjects = new Set(
              projectChoices.map((item) => item.id),
            );
            const accessRevoked =
              slot.accessRevoked ||
              Boolean(slot.projectId && !allowedProjects.has(slot.projectId));
            const visibleTasks = slot.tasks.filter((task) =>
              allowedProjects.has(task.projectId),
            );
            const projectIds =
              value.kind === "project"
                ? projectChoices.map((item) => item.id)
                : [null, ...projectChoices.map((item) => item.id)];
            const projectIndex = projectIds.indexOf(value.projectId);
            return (
              <View key={slot.slot} style={styles.card}>
                <Text style={styles.cardTitle}>
                  表示枠 {slot.slot} ·{" "}
                  {accessRevoked ? "プロジェクトを選択" : slot.title}
                </Text>
                <Text style={styles.updated}>
                  最終更新{" "}
                  {new Date(displayData.updatedAt).toLocaleString("ja-JP", {
                    timeZone: "Asia/Tokyo",
                  })}
                </Text>
                {preview && <WidgetPreview slot={preview} />}
                {Platform.OS === "android" && (
                  <Text style={styles.note}>
                    {value.kind === "calendar"
                      ? "カレンダーは2×2から追加・サイズ変更できます。タスクのある日は丸印で表示し、日付を押すとその日のタスクを開きます。"
                      : "タスク一覧は2×2から追加・サイズ変更できます。"}
                  </Text>
                )}
                <Pressable
                  accessibilityRole="button"
                  style={styles.option}
                  onPress={() => {
                    const kind = cycle(kinds, value.kind);
                    change(slot.slot, {
                      kind,
                      assignee: kind === "mine" ? "me" : value.assignee,
                      projectId:
                        kind === "project"
                          ? (value.projectId ?? projectChoices[0]?.id ?? null)
                          : value.projectId,
                    });
                  }}
                >
                  <Text>種類: {labels[value.kind]} ›</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  style={styles.option}
                  onPress={() => {
                    change(slot.slot, {
                      projectId:
                        projectIds[(projectIndex + 1) % projectIds.length] ??
                        null,
                    });
                  }}
                >
                  <Text>
                    プロジェクト:{" "}
                    {projectChoices.find((item) => item.id === value.projectId)
                      ?.name ?? "すべて"}{" "}
                    ›
                  </Text>
                </Pressable>
                {value.kind !== "mine" && (
                  <Pressable
                    accessibilityRole="button"
                    style={styles.option}
                    onPress={() =>
                      change(slot.slot, {
                        assignee: cycle(assignees, value.assignee),
                      })
                    }
                  >
                    <Text>担当: {labels[value.assignee]} ›</Text>
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  style={styles.option}
                  onPress={() =>
                    change(slot.slot, { period: cycle(periods, value.period) })
                  }
                >
                  <Text>期間: {labels[value.period]} ›</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  style={styles.option}
                  onPress={() =>
                    change(slot.slot, {
                      priority: cycle(priorities, value.priority),
                    })
                  }
                >
                  <Text>
                    優先度:{" "}
                    {value.priority === "all"
                      ? "すべて"
                      : PRIORITY_LABELS[value.priority]}{" "}
                    ›
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={!workspace.editable || busy}
                  style={styles.save}
                  onPress={() => void save(slot.slot)}
                >
                  <Text style={styles.saveText}>保存して反映</Text>
                </Pressable>
                {Platform.OS === "android" && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={!workspace.editable || busy || accessRevoked}
                    style={styles.addWidget}
                    onPress={() => void save(slot.slot, true)}
                  >
                    <Text style={styles.addWidgetText}>
                      保存してホーム画面に追加
                    </Text>
                  </Pressable>
                )}
                {accessRevoked && (
                  <Text style={styles.error}>
                    このプロジェクトへの参加権限はありません。設定を変更してください。
                  </Text>
                )}
                {visibleTasks.slice(0, 8).map((task) => (
                  <Pressable
                    key={task.id}
                    accessibilityRole="button"
                    style={styles.task}
                    onPress={() =>
                      router.push({
                        pathname: "/task/[id]",
                        params: { id: task.id },
                      })
                    }
                  >
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: task.projectColor },
                      ]}
                    />
                    <Text style={styles.taskText}>{task.title}</Text>
                    <Text style={styles.updated}>{task.dueDate ?? ""}</Text>
                  </Pressable>
                ))}
                {!visibleTasks.length && (
                  <Text style={styles.updated}>表示するタスクはありません</Text>
                )}
              </View>
            );
          })}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    loginRequired: { padding: 20, gap: 16 },
    header: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      padding: 18,
    },
    link: { color: colors.primary, fontWeight: "700" },
    title: { color: colors.foreground, fontSize: 21, fontWeight: "700" },
    content: { padding: 16, gap: 16, paddingBottom: 48 },
    note: { color: colors.mutedForeground, lineHeight: 21 },
    card: {
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
      padding: 16,
      gap: 9,
    },
    cardTitle: { fontSize: 17, fontWeight: "700", color: colors.foreground },
    updated: { color: colors.mutedForeground, fontSize: 12 },
    option: {
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    save: {
      backgroundColor: colors.primary,
      borderRadius: 8,
      padding: 12,
      alignItems: "center",
    },
    saveText: { color: colors.primaryForeground, fontWeight: "700" },
    addWidget: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.secondary,
      borderRadius: 8,
      padding: 12,
      alignItems: "center",
    },
    addWidgetText: { color: colors.primary, fontWeight: "700" },
    task: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingVertical: 7,
    },
    dot: { width: 8, height: 8, borderRadius: 4 },
    taskText: { color: colors.foreground, flex: 1 },
    error: { color: colors.destructive, padding: 12 },
  });
