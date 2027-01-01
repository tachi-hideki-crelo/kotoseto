import {
  filterTasks,
  isTaskVisible,
  type Snapshot,
  STATUS_LABELS,
  type Status,
  statusesForBoard,
  type Task,
  tokyoDate,
  type ViewConfig,
} from "@taskroom/shared";
import { type ReactNode, useMemo, useState } from "react";
import {
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { useColumns } from "../lib/columns-context";
import type { DragItem } from "../lib/mobile-drag";
import { type AppColors, useThemedStyles } from "../lib/theme";
import {
  boardColumnWidth,
  COLLAPSED_LIMIT,
  nextLimit,
  roomiestStatus,
} from "../lib/view-limit";
import { DragHandle, DragTargetView, useDragActive } from "./MobileDrag";
import { MonthCalendar } from "./MonthCalendar";
import { PeekTaskList } from "./ScrollPeek";
import { ShowMore } from "./ShowMore";
import { TimelineView } from "./TimelineView";

// The space between a board's columns.
const BOARD_GAP = 10;

export function TaskView({
  view,
  snapshot,
  index,
  count,
  editable,
  onConfigure,
  onMove,
  onStatusMove,
  renderTask,
  onDay,
  style,
}: {
  view: ViewConfig;
  snapshot: Snapshot;
  index: number;
  count: number;
  editable: boolean;
  onConfigure: () => void;
  onMove: (offset: -1 | 1) => void;
  onStatusMove: (task: Task, status: Status) => void;
  renderTask: (task: Task, card: boolean, dragItem?: DragItem) => ReactNode;
  onDay: (date: string, view: ViewConfig) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { styles } = useThemedStyles(createStyles);
  const { columnsForView, wide } = useColumns();
  // While an item is dragged the list shows its live order, so the arrows
  // (which move by the saved order) wait until it is let go. A task dragged
  // too: moving a view would move the places it was measured to drop on.
  const dragging = useDragActive();
  const canMoveUp = editable && !dragging && index > 0;
  const canMoveDown = editable && !dragging && index < count - 1;
  // 広い画面で全幅にしたボードは、列を横に並べる。縦長のスマホでは縦に並べる。
  const sideBySide = wide && columnsForView(view.id) === 1;
  // A half-width view, which may share its row with another: only then is
  // there a row's height to fill.
  const besideOthers = wide && columnsForView(view.id) === 2;
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [limit, setLimit] = useState(COLLAPSED_LIMIT);
  const [columnLimits, setColumnLimits] = useState<Record<string, number>>({});
  // The board's measured width, for columns side by side.
  const [boardWidth, setBoardWidth] = useState(0);
  const tasks = useMemo(
    () =>
      filterTasks(
        // Calendars keep completed tasks on their dates regardless of the
        // completed-task setting.
        view.type === "calendar"
          ? snapshot.tasks
          : snapshot.tasks.filter((task) =>
              isTaskVisible(task, snapshot.layout.completedTaskVisibility),
            ),
        view,
        snapshot.user.id,
        new Date(),
        snapshot.categories,
      ),
    [
      snapshot.tasks,
      snapshot.categories,
      snapshot.user.id,
      snapshot.layout.completedTaskVisibility,
      view,
    ],
  );
  // Kept while the statuses chosen stay the same (the view itself is made
  // anew for each render).
  const statusKey =
    view.type === "board" ? JSON.stringify(statusesForBoard(view)) : "[]";
  const boardStatuses = useMemo(
    () => JSON.parse(statusKey) as Status[],
    [statusKey],
  );
  // The room a row gives a board: every column side by side, or, of columns
  // stacked in a view beside others, the one with the most tasks (the first
  // of them on a tie), which has the most to show. Boards beside others only
  // (columns side by side all take it).
  const roomyStatus = useMemo(
    () =>
      view.type === "board" && besideOthers
        ? roomiestStatus(boardStatuses, tasks)
        : undefined,
    [view.type, besideOthers, tasks, boardStatuses],
  );
  // Columns side by side get equal widths, set outright from the board's
  // measured width (rounded down; growing shares out the pixels left over).
  // Flex shares alone were not enough: Yoga can size a column by its content
  // (flexBasis skipped while the row's width is unknown), so a column with
  // long tasks took most of the board and an empty one was a sliver.
  const columnWidth = sideBySide
    ? boardColumnWidth(boardWidth, boardStatuses.length, BOARD_GAP)
    : 0;
  const typeLabel = {
    list: "一覧",
    calendar: "カレンダー",
    board: "ボード",
    timeline: "タイムライン",
  }[view.type];
  return (
    <DragTargetView
      style={[styles.panel, style]}
      testID={`mobile-view:${view.id}`}
      target={{
        key: `view:${view.id}`,
        kind: "view",
        scope: "page",
        id: view.id,
      }}
      label={view.title}
      reorder={{ grid: columnsForView(view.id) === 2 }}
      enabled={editable}
    >
      <View style={styles.header}>
        <DragHandle
          style={styles.heading}
          item={{
            key: `view:${view.id}`,
            kind: "view",
            scope: "page",
            id: view.id,
            label: view.title,
          }}
          enabled={editable}
          accessibilityRole="button"
          accessibilityLabel={`${view.title}を移動`}
        >
          <Text style={styles.title}>{view.title}</Text>
          <Text style={styles.sub}>
            {typeLabel} · {tasks.length}件
          </Text>
        </DragHandle>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${view.title}を上へ移動`}
          disabled={!canMoveUp}
          onPress={() => onMove(-1)}
        >
          <Text style={[styles.action, !canMoveUp && styles.disabled]}>↑</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${view.title}を下へ移動`}
          disabled={!canMoveDown}
          onPress={() => onMove(1)}
        >
          <Text style={[styles.action, !canMoveDown && styles.disabled]}>
            ↓
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onConfigure}>
          <Text style={styles.action}>設定</Text>
        </Pressable>
      </View>
      {view.type === "list" && (
        <View style={styles.fill}>
          {!tasks.length && (
            <Text style={styles.empty}>表示するタスクはありません。</Text>
          )}
          <PeekTaskList
            items={tasks}
            limit={limit}
            // Only views laid out side by side share a row's height; one
            // alone (full width, or on a narrow screen) keeps the window it
            // always had.
            fill={besideOthers}
            renderItem={(task) => renderTask(task, false)}
          />
          <ShowMore
            total={tasks.length}
            limit={limit}
            label={view.title}
            onMore={() => setLimit(nextLimit)}
            onCollapse={() => setLimit(COLLAPSED_LIMIT)}
          />
        </View>
      )}
      {view.type === "board" && (
        <View
          style={[styles.board, styles.fill, sideBySide && styles.boardRow]}
          testID={`board:${view.id}`}
          onLayout={
            sideBySide
              ? (event) => setBoardWidth(event.nativeEvent.layout.width)
              : undefined
          }
        >
          {boardStatuses.map((status) => {
            const columnTasks = tasks.filter((task) => task.status === status);
            const columnLimit = columnLimits[status] ?? COLLAPSED_LIMIT;
            const takesRoom =
              sideBySide || (besideOthers && status === roomyStatus);
            return (
              <DragTargetView
                key={status}
                style={[
                  styles.column,
                  sideBySide &&
                    (columnWidth > 0
                      ? { width: columnWidth, flexGrow: 1, flexShrink: 0 }
                      : styles.columnInRow),
                  !sideBySide && takesRoom && styles.fill,
                ]}
                testID={`board-column:${view.id}:${status}`}
                target={{
                  key: `board:${view.id}:${status}`,
                  kind: "task",
                  scope: view.id,
                  id: status,
                }}
                label={STATUS_LABELS[status]}
                accepts={(item) =>
                  tasks.find((task) => task.id === item.id)?.status !== status
                }
                enabled={editable}
                onDrop={(item) => {
                  const task = tasks.find(
                    (candidate) => candidate.id === item.id,
                  );
                  if (task && task.status !== status)
                    onStatusMove(task, status);
                }}
              >
                <Text style={styles.columnTitle}>
                  {STATUS_LABELS[status]} · {columnTasks.length}
                </Text>
                {!columnTasks.length && (
                  <Text style={styles.empty}>タスクなし</Text>
                )}
                <PeekTaskList
                  items={columnTasks}
                  limit={columnLimit}
                  fill={takesRoom}
                  renderItem={(task) =>
                    renderTask(task, true, {
                      key: `board:${view.id}:${task.id}`,
                      kind: "task",
                      scope: view.id,
                      id: task.id,
                      label: task.title,
                    })
                  }
                />
                <ShowMore
                  total={columnTasks.length}
                  limit={columnLimit}
                  label={`${view.title}の${STATUS_LABELS[status]}`}
                  onMore={() =>
                    setColumnLimits((prev) => ({
                      ...prev,
                      [status]: nextLimit(prev[status] ?? COLLAPSED_LIMIT),
                    }))
                  }
                  onCollapse={() =>
                    setColumnLimits((prev) => ({
                      ...prev,
                      [status]: COLLAPSED_LIMIT,
                    }))
                  }
                />
              </DragTargetView>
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
    </DragTargetView>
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
    heading: { flex: 1, minHeight: 44, justifyContent: "center" },
    title: { color: colors.foreground, fontSize: 15, fontWeight: "700" },
    sub: { color: colors.mutedForeground, fontSize: 11, marginTop: 3 },
    action: { color: colors.primary, fontSize: 12, fontWeight: "700" },
    disabled: { opacity: 0.3 },
    empty: { color: colors.mutedForeground, fontSize: 12, paddingVertical: 10 },
    // A view as tall as its row (side by side with a taller one) shows more of
    // its tasks there; any height left stays empty at its bottom.
    fill: { flexGrow: 1 },
    board: { gap: BOARD_GAP },
    // Columns side by side share the board's height, so a short one's tasks
    // can fill it as well.
    boardRow: { flexDirection: "row", alignItems: "stretch" },
    column: { backgroundColor: colors.muted, borderRadius: 18, padding: 10 },
    // Until the board is measured: equal shares of its width. Shrinkable:
    // `flex: 1` in React Native does not shrink, so a column measured by its
    // content (its longest task unwrapped) stayed that wide and pushed the
    // next ones out of the panel.
    columnInRow: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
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
