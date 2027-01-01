import type { WidgetSlot } from "@taskroom/api/mobile";
import { PRIORITY_LABELS } from "@taskroom/shared";
import { router, useLocalSearchParams } from "expo-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WidgetPreview } from "../components/WidgetPreview";
import { api, errorMessage } from "../lib/api";
import { ipadContentWidth } from "../lib/ipad-layout";
import {
  useKeyboardSafeEdges,
  useRevealFocusedInput,
} from "../lib/keyboard-safe-area";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { widgetGuide, widgetKindNote } from "../lib/widget-guide";
import { publishUserWidgets, requestAddWidget } from "../lib/widgets";
import { widgetDisplayData, widgetPayload } from "../lib/widgets-data";
import { useWorkspace } from "../lib/workspace";

type WidgetData = Awaited<ReturnType<typeof api.widgets.read>>;
const kinds: WidgetSlot["kind"][] = ["mine", "calendar", "project", "notes"];
const guidePlatform = Platform.OS === "ios" ? "ios" : "android";
const guide = widgetGuide(guidePlatform);
const periods: WidgetSlot["period"][] = [
  "today",
  "week",
  "month",
  "all",
  "none",
];
// A calendar lists days that have deadlines, so it cannot show undated tasks.
const calendarPeriods = periods.filter((period) => period !== "none");
const sorts: WidgetSlot["sort"][] = ["due", "priority", "updated"];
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
  notes: "メモ",
  today: "今日",
  week: "7日間",
  month: "今月",
  all: "すべて",
  none: "期限未設定",
  due: "期限が近い順",
  priority: "優先度が高い順",
  updated: "更新が新しい順",
  me: "自分",
  unassigned: "担当なし",
};
function cycle<T>(options: readonly T[], current: T): T {
  return options[(options.indexOf(current) + 1) % options.length];
}

// The saved settings of every slot, except those with unsaved edits.
function draftsFrom(
  data: WidgetData,
  current: Record<number, WidgetSlot>,
  edited: ReadonlyMap<number, number>,
): Record<number, WidgetSlot> {
  return Object.fromEntries(
    data.slots.map((slot) => [
      slot.slot,
      edited.has(slot.slot) && current[slot.slot]
        ? current[slot.slot]
        : {
            slot: slot.slot,
            kind: slot.kind,
            projectId: slot.projectId,
            assignee: slot.assignee,
            period: slot.period,
            priority: slot.priority,
            sort: slot.sort,
            name: slot.name,
            addButton: slot.addButton ?? false,
          },
    ]),
  );
}

// Pressable reports `disabled` to screen readers by itself.
function Option({
  locked,
  onPress,
  children,
}: {
  locked: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const { styles } = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={locked}
      style={[styles.option, locked && styles.disabled]}
      onPress={onPress}
    >
      {children}
    </Pressable>
  );
}

export default function WidgetsRoute() {
  const { userId, authInvalid } = useWorkspace();
  return (
    <WidgetSettings key={authInvalid ? "anonymous" : (userId ?? "anonymous")} />
  );
}

function WidgetSettings() {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const params = useLocalSearchParams<{ slot?: string }>();
  const [data, setData] = useState<WidgetData | null>(null);
  const [draft, setDraft] = useState<Record<number, WidgetSlot>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);
  const scroll = useRef<ScrollViewInstance>(null);
  const safeEdges = useKeyboardSafeEdges();
  const scrollContent = useRevealFocusedInput(scroll);
  const latestRead = useRef<{
    generation: number;
    promise: Promise<WidgetData>;
  } | null>(null);
  const dirty = useRef(new Map<number, number>());
  const mounted = useRef(true);
  const selected = Number(params.slot);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      loadGeneration.current += 1;
    };
  }, []);

  const beginRead = useCallback(() => {
    const read = {
      generation: ++loadGeneration.current,
      promise: Promise.resolve().then(() => api.widgets.read()),
    };
    latestRead.current = read;
    return read;
  }, []);
  const load = useCallback(async () => {
    if (!workspace.userId || workspace.authInvalid || !workspace.online) return;
    const read = beginRead();
    try {
      const next = await read.promise;
      if (read.generation !== loadGeneration.current) return;
      setData(next);
      setDraft((current) => draftsFrom(next, current, dirty.current));
      setError(null);
    } catch (cause) {
      if (read.generation === loadGeneration.current)
        setError(errorMessage(cause));
    }
  }, [beginRead, workspace.userId, workspace.authInvalid, workspace.online]);
  useEffect(() => {
    void load();
    return () => {
      loadGeneration.current += 1;
    };
  }, [load]);
  useEffect(() => {
    if (workspace.userId && !workspace.authInvalid) return;
    loadGeneration.current += 1;
    setData(null);
    setDraft({});
    dirty.current.clear();
    setError(null);
  }, [workspace.userId, workspace.authInvalid]);

  function change(slot: number, update: Partial<WidgetSlot>) {
    dirty.current.set(slot, (dirty.current.get(slot) ?? 0) + 1);
    setDraft((current) => ({
      ...current,
      [slot]: { ...current[slot], ...update },
    }));
  }
  async function publishCurrent(userId: string) {
    let read = beginRead();
    while (mounted.current) {
      const outcome = await read.promise.then(
        (next) => ({ ok: true as const, next }),
        (cause: unknown) => ({ ok: false as const, cause }),
      );
      if (!mounted.current) return false;
      if (read.generation !== loadGeneration.current) {
        // Follow a newer refresh, including one that has already finished.
        // An invalidated read with no replacement needs a fresh request.
        const latest = latestRead.current;
        read =
          latest?.generation === loadGeneration.current ? latest : beginRead();
        continue;
      }
      if (!outcome.ok) throw outcome.cause;
      // Signing out has just cleared what this would save again.
      if (workspace.isSigningOut()) return false;
      setData(outcome.next);
      // A slot unlocked since the last read had no true addButton until now.
      setDraft((current) => draftsFrom(outcome.next, current, dirty.current));
      await publishUserWidgets(
        userId,
        widgetDisplayData(
          outcome.next,
          workspace.data?.projects ?? [],
          workspace.data?.layout?.theme,
          workspace.data?.layout?.completedTaskVisibility,
        ),
      );
      return mounted.current;
    }
    return false;
  }
  async function save(slot: number, addToHome = false) {
    if (!workspace.editable || busy || !workspace.userId) return;
    loadGeneration.current += 1;
    const savedRevision = dirty.current.get(slot);
    setBusy(true);
    try {
      await api.widgets.configure(draft[slot]);
      if (!mounted.current) return;
      // Supersede reads started before the server committed. A read refresh
      // must not cancel publication of this user's successful save.
      if (dirty.current.get(slot) === savedRevision) dirty.current.delete(slot);
      if (!(await publishCurrent(workspace.userId))) return;
      if (addToHome) {
        const supported = await requestAddWidget(slot);
        if (!mounted.current) return;
        if (!supported)
          Alert.alert(
            "ウィジェット",
            `このホーム画面ではアプリからの追加に対応していません。ホーム画面のウィジェット一覧から「コトセト 表示枠${slot}」を追加してください。`,
          );
      } else Alert.alert("ウィジェット", "設定を保存しました");
    } catch (cause) {
      if (mounted.current) Alert.alert("ウィジェット", errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const displayData = data
    ? widgetDisplayData(
        data,
        workspace.data?.projects ?? [],
        workspace.data?.layout?.theme,
        workspace.data?.layout?.completedTaskVisibility,
      )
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
    <SafeAreaView style={styles.page} edges={safeEdges}>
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
      <ScrollView
        ref={scroll}
        innerViewRef={scrollContent}
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
      >
        <Text style={styles.note}>{guide.intro}</Text>
        {guide.placement && <Text style={styles.note}>{guide.placement}</Text>}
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
            // Missing from an older server. A lost project does not matter
            // here: choosing another one would not unlock the slot.
            const locked = Boolean(slot.locked);
            const accessRevoked =
              !locked &&
              (slot.accessRevoked ||
                Boolean(
                  slot.projectId && !allowedProjects.has(slot.projectId),
                ));
            const projectIds = [null, ...projectChoices.map((item) => item.id)];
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
                {locked && (
                  <Text style={styles.locked}>
                    この表示枠は、今のプランでは使えません
                  </Text>
                )}
                <Text style={styles.note}>
                  {widgetKindNote(guidePlatform, value.kind)}
                </Text>
                <View style={styles.option}>
                  <Text style={styles.label}>名前</Text>
                  <TextInput
                    accessibilityLabel={`表示枠${slot.slot}の名前`}
                    accessibilityState={{ disabled: locked }}
                    editable={!locked}
                    style={[styles.input, locked && styles.disabled]}
                    value={value.name ?? ""}
                    maxLength={30}
                    placeholder="未設定（種類に合わせた名前）"
                    placeholderTextColor={colors.faded}
                    onChangeText={(name) => change(slot.slot, { name })}
                  />
                </View>
                <Option
                  locked={locked}
                  onPress={() => {
                    const kind = cycle(kinds, value.kind);
                    change(slot.slot, {
                      kind,
                      assignee: kind === "mine" ? "me" : value.assignee,
                      period:
                        kind === "calendar" && value.period === "none"
                          ? "month"
                          : value.period,
                    });
                  }}
                >
                  <Text style={styles.optionText}>
                    種類: {labels[value.kind]} ›
                  </Text>
                </Option>
                {/* Only the Android widget can hold a button of its own. A
                    locked slot is always read with it off, whatever is saved. */}
                {value.kind === "notes" &&
                  Platform.OS === "android" &&
                  !locked && (
                    <Option
                      locked={false}
                      onPress={() =>
                        change(slot.slot, { addButton: !value.addButton })
                      }
                    >
                      <Text style={styles.optionText}>
                        「メモを追加」ボタン:{" "}
                        {value.addButton ? "表示する" : "表示しない"} ›
                      </Text>
                    </Option>
                  )}
                {/* Memos are personal, so the task filters do not apply to them. */}
                {value.kind !== "notes" && (
                  <>
                    {/* A locked slot can keep a project the user has left. */}
                    {(!locked || projectIndex >= 0) && (
                      <Option
                        locked={locked}
                        onPress={() => {
                          change(slot.slot, {
                            projectId:
                              projectIds[
                                (projectIndex + 1) % projectIds.length
                              ] ?? null,
                          });
                        }}
                      >
                        <Text style={styles.optionText}>
                          プロジェクト:{" "}
                          {projectChoices.find(
                            (item) => item.id === value.projectId,
                          )?.name ?? "すべて"}{" "}
                          ›
                        </Text>
                      </Option>
                    )}
                    {value.kind !== "mine" && (
                      <Option
                        locked={locked}
                        onPress={() =>
                          change(slot.slot, {
                            assignee: cycle(assignees, value.assignee),
                          })
                        }
                      >
                        <Text style={styles.optionText}>
                          担当: {labels[value.assignee]} ›
                        </Text>
                      </Option>
                    )}
                    <Option
                      locked={locked}
                      onPress={() =>
                        change(slot.slot, {
                          period: cycle(
                            value.kind === "calendar"
                              ? calendarPeriods
                              : periods,
                            value.period,
                          ),
                        })
                      }
                    >
                      <Text style={styles.optionText}>
                        期間: {labels[value.period]} ›
                      </Text>
                    </Option>
                    <Option
                      locked={locked}
                      onPress={() =>
                        change(slot.slot, {
                          priority: cycle(priorities, value.priority),
                        })
                      }
                    >
                      <Text style={styles.optionText}>
                        優先度:{" "}
                        {value.priority === "all"
                          ? "すべて"
                          : PRIORITY_LABELS[value.priority]}{" "}
                        ›
                      </Text>
                    </Option>
                    {value.kind !== "calendar" && (
                      <Option
                        locked={locked}
                        onPress={() =>
                          change(slot.slot, { sort: cycle(sorts, value.sort) })
                        }
                      >
                        <Text style={styles.optionText}>
                          並び順: {labels[value.sort]} ›
                        </Text>
                      </Option>
                    )}
                  </>
                )}
                <Pressable
                  accessibilityRole="button"
                  disabled={!workspace.editable || busy || locked}
                  style={[styles.save, locked && styles.disabled]}
                  onPress={() => void save(slot.slot)}
                >
                  <Text style={styles.saveText}>保存して反映</Text>
                </Pressable>
                {Platform.OS === "android" && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={
                      !workspace.editable || busy || accessRevoked || locked
                    }
                    style={[styles.addWidget, locked && styles.disabled]}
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
    label: { color: colors.mutedForeground, fontSize: 12 },
    // Option rows set their color explicitly; the default text color is black in dark mode.
    optionText: { color: colors.foreground },
    input: {
      color: colors.foreground,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      marginTop: 6,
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
    error: { color: colors.destructive, padding: 12 },
    locked: { color: colors.foreground, fontWeight: "700", lineHeight: 21 },
    disabled: { opacity: 0.45 },
  });
