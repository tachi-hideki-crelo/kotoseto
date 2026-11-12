import {
  type Snapshot,
  shiftCalendarMonth,
  type Task,
  timelineDays,
  timelineRange,
  timelineSpan,
  tokyoDate,
} from "@taskroom/shared";
import { router } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { COLLAPSED_LIMIT, canPeekScroll, nextLimit } from "../lib/view-limit";
import { DescriptionMark } from "./DescriptionMark";
import { PeekTaskList, ScrollPeek, usePeekRendered } from "./ScrollPeek";
import { ShowMore } from "./ShowMore";

const dayWidth = 38,
  labelWidth = 150,
  rowHeight = 68;
export function TimelineView({
  tasks,
  snapshot,
  renderTask,
}: {
  tasks: Task[];
  snapshot: Snapshot;
  renderTask: (task: Task, card: boolean) => ReactNode;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [limit, setLimit] = useState(COLLAPSED_LIMIT);
  const [unscheduledLimit, setUnscheduledLimit] = useState(COLLAPSED_LIMIT);
  const [showUnscheduled, setShowUnscheduled] = useState(false);
  const days = useMemo(() => timelineDays(month), [month]);
  const projects = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project])),
    [snapshot.projects],
  );
  const rows = tasks.flatMap((task) => {
    const span = timelineSpan(task, days);
    return span ? [{ task, span }] : [];
  });
  const unscheduled = tasks.filter((task) => !timelineRange(task));
  // しまった状態で 4 件以上あるときは、日付の行と 3 件ぶんの高さに収め、
  // 右側のツマミでスクロールして続きを見られるようにする。
  const peek = canPeekScroll(rows.length, limit);
  const [rendered, renderMore] = usePeekRendered();
  const shownRows = rows.slice(0, peek ? rendered : limit);
  // 窓の外にある行は、読み上げ機能から隠す（続きは「さらに表示」で読む）。
  const hiddenRow = (index: number) =>
    peek && index >= COLLAPSED_LIMIT
      ? ({
          accessibilityElementsHidden: true,
          importantForAccessibility: "no-hide-descendants",
        } as const)
      : {};
  const today = tokyoDate();
  const scroll = useRef<ScrollView>(null);
  const initialOffset = Math.max(0, days.indexOf(today) - 1) * dayWidth;
  useEffect(() => {
    scroll.current?.scrollTo({
      x:
        month === today.slice(0, 7)
          ? Math.max(0, Number(today.slice(8)) - 2) * dayWidth
          : 0,
      animated: false,
    });
  }, [month, today]);
  function changeMonth(offset: number) {
    setMonth((value) => shiftCalendarMonth(value, offset));
    setLimit(COLLAPSED_LIMIT);
    setUnscheduledLimit(COLLAPSED_LIMIT);
  }
  function open(task: Task) {
    router.push({ pathname: "/task/[id]", params: { id: task.id } });
  }
  return (
    <View>
      <View style={styles.navigation}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="タイムラインの前の月"
          onPress={() => changeMonth(-1)}
          style={styles.arrow}
        >
          <Text style={styles.link}>‹</Text>
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={styles.month}>
          {Number(month.slice(0, 4))}年{Number(month.slice(5))}月
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="タイムラインの次の月"
          onPress={() => changeMonth(1)}
          style={styles.arrow}
        >
          <Text style={styles.link}>›</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setMonth(today.slice(0, 7));
            setLimit(COLLAPSED_LIMIT);
            setUnscheduledLimit(COLLAPSED_LIMIT);
          }}
          style={styles.arrow}
        >
          <Text style={styles.link}>今月</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>
        開始から期限までの期間 · 横にスクロールできます
      </Text>
      <View style={styles.timelineFrame}>
        <MaybePeek
          peek={peek}
          height={rowHeight * (COLLAPSED_LIMIT + 1)}
          onNearEnd={renderMore}
        >
          <View style={styles.timeline}>
            <View style={{ width: labelWidth }}>
              <View style={styles.label}>
                <Text style={styles.hint}>タスク / プロジェクト</Text>
              </View>
              {shownRows.map(({ task, span }, index) => {
                const project = projects.get(task.projectId),
                  color = project?.color ?? "#62866b";
                return (
                  <Pressable
                    key={task.id}
                    {...hiddenRow(index)}
                    accessibilityRole="button"
                    accessibilityLabel={`${task.title}の詳細を開く`}
                    onPress={() => open(task)}
                    style={styles.label}
                  >
                    <View style={styles.titleRow}>
                      <Text
                        style={[
                          styles.taskTitle,
                          styles.titleText,
                          task.status === "done" && styles.done,
                        ]}
                        numberOfLines={1}
                      >
                        {task.status === "done" ? "✓ " : ""}
                        {task.title}
                      </Text>
                      <DescriptionMark task={task} />
                    </View>
                    <Text
                      style={[styles.project, { borderLeftColor: color }]}
                      numberOfLines={1}
                    >
                      {project?.emoji ? `${project.emoji} ` : ""}
                      {project?.name}
                    </Text>
                    <Text style={styles.hint}>
                      {span.start.slice(5)} 〜 {span.end.slice(5)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <ScrollView
              ref={scroll}
              horizontal
              nestedScrollEnabled
              style={styles.scroll}
              contentOffset={{ x: initialOffset, y: 0 }}
              accessibilityLabel="タスクのタイムライン"
              showsHorizontalScrollIndicator
            >
              <View style={{ width: days.length * dayWidth }}>
                <View style={styles.track}>
                  {days.map((day) => (
                    <View
                      key={day}
                      style={[styles.date, day === today && styles.today]}
                    >
                      <Text style={styles.dayNumber}>
                        {Number(day.slice(8))}
                      </Text>
                      <Text style={styles.hint}>
                        {
                          ["日", "月", "火", "水", "木", "金", "土"][
                            new Date(`${day}T00:00:00Z`).getUTCDay()
                          ]
                        }
                      </Text>
                    </View>
                  ))}
                </View>
                {shownRows.map(({ task, span }, index) => {
                  const color =
                    projects.get(task.projectId)?.color ?? "#62866b";
                  return (
                    <View
                      key={task.id}
                      {...hiddenRow(index)}
                      style={styles.track}
                    >
                      {days.map((day) => (
                        <View
                          key={day}
                          style={[
                            styles.trackDay,
                            day === today && styles.today,
                          ]}
                        />
                      ))}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${task.title}、${span.start}から${span.end}、詳細を開く`}
                        onPress={() => open(task)}
                        style={[
                          styles.bar,
                          {
                            left: span.offset * dayWidth + 2,
                            width: span.length * dayWidth - 4,
                            borderColor: color,
                            backgroundColor: `${color}40`,
                          },
                        ]}
                      >
                        <Text style={styles.taskTitle} numberOfLines={1}>
                          {task.status === "done" ? "✓ " : ""}
                          {task.title}
                        </Text>
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </MaybePeek>
      </View>
      {!rows.length && (
        <Text style={styles.empty}>
          この月に予定されているタスクはありません。
        </Text>
      )}
      <ShowMore
        total={rows.length}
        limit={limit}
        label="タイムラインの"
        onMore={() => setLimit(nextLimit)}
        onCollapse={() => setLimit(COLLAPSED_LIMIT)}
      />
      {unscheduled.length > 0 && (
        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showUnscheduled }}
            onPress={() => setShowUnscheduled((value) => !value)}
            style={styles.more}
          >
            <Text style={styles.link}>
              {showUnscheduled ? "▾" : "▸"} 日付未設定のタスク ·{" "}
              {unscheduled.length}件
            </Text>
          </Pressable>
          {showUnscheduled && (
            <PeekTaskList
              items={unscheduled}
              limit={unscheduledLimit}
              renderItem={(task) => renderTask(task, false)}
            />
          )}
          {showUnscheduled && (
            <ShowMore
              total={unscheduled.length}
              limit={unscheduledLimit}
              label="日付未設定のタスクを"
              onMore={() => setUnscheduledLimit(nextLimit)}
              onCollapse={() => setUnscheduledLimit(COLLAPSED_LIMIT)}
            />
          )}
        </View>
      )}
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    titleRow: { flexDirection: "row", alignItems: "center" },
    titleText: { flexShrink: 1 },
    navigation: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      marginBottom: 8,
    },
    arrow: {
      minWidth: 44,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.muted,
      borderRadius: 12,
    },
    link: { color: colors.primary, fontSize: 13, fontWeight: "700" },
    month: {
      flex: 1,
      color: colors.foreground,
      fontSize: 15,
      fontWeight: "700",
      textAlign: "center",
    },
    hint: { color: colors.mutedForeground, fontSize: 10, marginVertical: 3 },
    timelineFrame: {
      overflow: "hidden",
      marginTop: 8,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
    },
    timeline: { flexDirection: "row" },
    scroll: { flex: 1 },
    label: {
      width: labelWidth,
      height: rowHeight,
      padding: 9,
      justifyContent: "center",
      borderRightWidth: 1,
      borderRightColor: colors.border,
      backgroundColor: colors.card,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    taskTitle: { color: colors.foreground, fontSize: 12, fontWeight: "600" },
    done: { textDecorationLine: "line-through", color: colors.mutedForeground },
    project: {
      color: colors.mutedForeground,
      fontSize: 10,
      borderLeftWidth: 3,
      paddingLeft: 5,
      marginTop: 4,
    },
    track: {
      flexDirection: "row",
      position: "relative",
      height: rowHeight,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    date: {
      width: dayWidth,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.muted,
      borderRightWidth: 1,
      borderRightColor: colors.border,
    },
    dayNumber: { color: colors.foreground, fontSize: 12 },
    trackDay: {
      width: dayWidth,
      borderRightWidth: 1,
      borderRightColor: colors.border,
    },
    today: { backgroundColor: colors.accent },
    bar: {
      position: "absolute",
      top: 16,
      height: 36,
      borderWidth: 2,
      borderRadius: 8,
      paddingHorizontal: 6,
      justifyContent: "center",
    },
    empty: { color: colors.mutedForeground, fontSize: 12, paddingVertical: 12 },
    more: { minHeight: 44, justifyContent: "center", paddingVertical: 12 },
  });

function MaybePeek({
  peek,
  height,
  onNearEnd,
  children,
}: {
  peek: boolean;
  height: number;
  onNearEnd: () => void;
  children: ReactNode;
}) {
  if (!peek) return children;
  return (
    <ScrollPeek height={height} onNearEnd={onNearEnd}>
      {children}
    </ScrollPeek>
  );
}
