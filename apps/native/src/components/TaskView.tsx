import {
  filterTasks,
  isTaskVisible,
  type Snapshot,
  STATUS_LABELS,
  statusesForBoard,
  type Task,
  tokyoDate,
  type ViewConfig,
} from "@taskroom/shared";
import { type ReactNode, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { MonthCalendar } from "./MonthCalendar";
import { TimelineView } from "./TimelineView";

export function TaskView({
  view,
  snapshot,
  index,
  count,
  editable,
  onConfigure,
  onMove,
  renderTask,
  onDay,
}: {
  view: ViewConfig;
  snapshot: Snapshot;
  index: number;
  count: number;
  editable: boolean;
  onConfigure: () => void;
  onMove: (offset: -1 | 1) => void;
  renderTask: (task: Task, card: boolean) => ReactNode;
  onDay: (date: string, view: ViewConfig) => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [limit, setLimit] = useState(40);
  const tasks = useMemo(
    () =>
      filterTasks(
        snapshot.tasks.filter((task) =>
          isTaskVisible(task, snapshot.layout.completedTaskVisibility),
        ),
        view,
        snapshot.user.id,
      ),
    [
      snapshot.tasks,
      snapshot.user.id,
      snapshot.layout.completedTaskVisibility,
      view,
    ],
  );
  const visible = tasks.slice(0, limit);
  const remaining =
    view.type === "board"
      ? statusesForBoard(view).reduce(
          (sum, status) =>
            sum +
            Math.max(
              0,
              tasks.filter((task) => task.status === status).length - limit,
            ),
          0,
        )
      : Math.max(0, tasks.length - limit);
  const typeLabel = {
    list: "一覧",
    calendar: "カレンダー",
    board: "ボード",
    cards: "カード",
    timeline: "タイムライン",
  }[view.type];
  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.heading}>
          <Text style={styles.title}>{view.title}</Text>
          <Text style={styles.sub}>
            {typeLabel} · {tasks.length}件
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={!editable || index === 0}
          onPress={() => onMove(-1)}
        >
          <Text
            style={[
              styles.action,
              (!editable || index === 0) && styles.disabled,
            ]}
          >
            ↑
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!editable || index === count - 1}
          onPress={() => onMove(1)}
        >
          <Text
            style={[
              styles.action,
              (!editable || index === count - 1) && styles.disabled,
            ]}
          >
            ↓
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onConfigure}>
          <Text style={styles.action}>設定</Text>
        </Pressable>
      </View>
      {(view.type === "list" || view.type === "cards") && (
        <View>
          {!tasks.length && (
            <Text style={styles.empty}>表示するタスクはありません。</Text>
          )}
          {visible.map((task) => (
            <View key={task.id}>{renderTask(task, view.type === "cards")}</View>
          ))}
        </View>
      )}
      {view.type === "board" && (
        <View style={styles.board}>
          {statusesForBoard(view).map((status) => {
            const columnTasks = tasks.filter((task) => task.status === status);
            const column = columnTasks.slice(0, limit);
            return (
              <View key={status} style={styles.column}>
                <Text style={styles.columnTitle}>
                  {STATUS_LABELS[status]} · {columnTasks.length}
                </Text>
                {!column.length && <Text style={styles.empty}>タスクなし</Text>}
                {column.map((task) => (
                  <View key={task.id}>{renderTask(task, true)}</View>
                ))}
              </View>
            );
          })}
        </View>
      )}
      {view.type === "calendar" && (
        <MonthCalendar
          tasks={tasks}
          projects={snapshot.projects}
          month={month}
          selectedDay={selectedDay}
          onMonth={(next) => {
            setMonth(next);
            setSelectedDay(null);
          }}
          onDay={(date) => {
            setSelectedDay(date);
            onDay(date, view);
          }}
        />
      )}
      {view.type === "timeline" && (
        <TimelineView
          tasks={tasks}
          snapshot={snapshot}
          renderTask={renderTask}
        />
      )}
      {view.type !== "calendar" &&
        view.type !== "timeline" &&
        remaining > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setLimit((value) => value + 40)}
            style={styles.more}
          >
            <Text style={styles.action}>さらに表示（残り{remaining}件）</Text>
          </Pressable>
        )}
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    weekdays: {
      flexDirection: "row",
      backgroundColor: colors.muted,
      borderTopLeftRadius: 10,
      borderTopRightRadius: 10,
    },
    weekday: {
      width: "14.28%",
      textAlign: "center",
      paddingVertical: 10,
      fontSize: 11,
      color: colors.mutedForeground,
    },
    panel: {
      padding: 14,
      marginBottom: 14,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      marginBottom: 12,
    },
    heading: { flex: 1 },
    title: { color: colors.foreground, fontSize: 15, fontWeight: "700" },
    sub: { color: colors.mutedForeground, fontSize: 11, marginTop: 3 },
    action: { color: colors.primary, fontSize: 12, fontWeight: "700" },
    disabled: { opacity: 0.3 },
    empty: { color: colors.mutedForeground, fontSize: 12, paddingVertical: 10 },
    more: { alignItems: "center", paddingVertical: 10 },
    board: { gap: 10 },
    column: { backgroundColor: colors.muted, borderRadius: 18, padding: 10 },
    columnTitle: {
      color: colors.foreground,
      fontSize: 12,
      fontWeight: "700",
      marginBottom: 6,
    },
    monthHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: 12,
    },
    calendarGrid: { flexDirection: "row", flexWrap: "wrap", marginBottom: 12 },
    calendarDay: {
      width: "14.28%",
      height: 46,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 0.5,
      borderColor: colors.border,
    },
    selectedDay: { backgroundColor: colors.mint },
    dayNumber: { color: colors.foreground, fontSize: 11 },
    faded: { color: colors.faded },
    calendarDot: {
      width: 5,
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.primary,
      marginTop: 3,
    },
  });
