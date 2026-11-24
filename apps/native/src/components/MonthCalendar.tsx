import {
  holidayName,
  type Project,
  shiftCalendarMonth,
  type Task,
  tokyoDate,
} from "@taskroom/shared";
import { router } from "expo-router";
import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { monthWeeks } from "../lib/calendar";
import { type AppColors, useThemedStyles } from "../lib/theme";

const weekdays = ["月", "火", "水", "木", "金", "土", "日"],
  maxLanes = 4;
// Height of the date row above the task bars; a week with a holiday adds a
// line for its name.
const DATE_ROW = 40,
  HOLIDAY_DATE_ROW = 54;
export function MonthCalendar({
  tasks,
  projects,
  month,
  selectedDay,
  counts,
  onMonth,
  onDay,
}: {
  tasks: Task[];
  projects: Project[];
  month: string;
  selectedDay?: string | null;
  counts?: Record<string, number>;
  onMonth: (month: string) => void;
  onDay: (date: string) => void;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const weeks = useMemo(() => monthWeeks(tasks, month), [tasks, month]);
  const projectColors = useMemo(
    () => new Map(projects.map((project) => [project.id, project.color])),
    [projects],
  );
  const today = tokyoDate();
  return (
    <View>
      <View style={styles.navigation}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="カレンダーの前の月"
          onPress={() => onMonth(shiftCalendarMonth(month, -1))}
          style={styles.arrow}
        >
          <Text style={styles.link}>‹</Text>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>
          {Number(month.slice(0, 4))}年{Number(month.slice(5))}月
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="カレンダーの次の月"
          onPress={() => onMonth(shiftCalendarMonth(month, 1))}
          style={styles.arrow}
        >
          <Text style={styles.link}>›</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => onMonth(today.slice(0, 7))}
          style={styles.arrow}
        >
          <Text style={styles.link}>今月</Text>
        </Pressable>
      </View>
      <View style={styles.table}>
        <View style={styles.weekdays}>
          {weekdays.map((day) => (
            <Text key={day} style={styles.weekday}>
              {day}
            </Text>
          ))}
        </View>
        {weeks.map((week) => {
          const lanes = Math.min(week.lanes, maxLanes),
            hidden = week.bars.filter((bar) => bar.lane >= maxLanes).length;
          const holidays = week.days.map((day) => holidayName(day.date));
          const top = holidays.some(Boolean) ? HOLIDAY_DATE_ROW : DATE_ROW;
          return (
            <View
              key={week.days[0].date}
              style={[
                styles.week,
                { height: top + Math.max(lanes, 1) * 24 + (hidden ? 22 : 0) },
              ]}
            >
              <View style={styles.days}>
                {week.days.map((day, index) => {
                  const holiday = holidays[index];
                  return (
                    <Pressable
                      key={day.date}
                      accessibilityRole="button"
                      accessibilityLabel={`${day.date}${holiday ? `、祝日 ${holiday}` : ""}、タスク${counts?.[day.date] ?? day.tasks.length}件`}
                      onPress={() => onDay(day.date)}
                      style={[
                        styles.day,
                        holiday && day.inMonth && styles.holiday,
                        day.date === selectedDay && styles.selected,
                      ]}
                    >
                      <Text
                        style={[
                          styles.number,
                          !day.inMonth && styles.faded,
                          day.date === today && styles.today,
                          holiday && day.inMonth && styles.holidayNumber,
                        ]}
                      >
                        {Number(day.date.slice(-2))}
                      </Text>
                      {/* A holiday is plain red text, never a filled bar like a task. */}
                      {holiday && (
                        <Text
                          testID={`calendar-holiday:${day.date}`}
                          numberOfLines={1}
                          style={[
                            styles.holidayName,
                            !day.inMonth && styles.faded,
                          ]}
                        >
                          {holiday}
                        </Text>
                      )}
                      {(counts?.[day.date] ?? day.tasks.length) > 0 && (
                        <View style={styles.dot} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
              {week.bars
                .filter((bar) => bar.lane < maxLanes)
                .map((bar) => (
                  <Pressable
                    key={bar.task.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${bar.task.title}、${bar.start}から${bar.end}、詳細を開く`}
                    onPress={() =>
                      router.push({
                        pathname: "/task/[id]",
                        params: { id: bar.task.id },
                      })
                    }
                    style={[
                      styles.bar,
                      {
                        left: `${(bar.offset / 7) * 100}%`,
                        width: `${(bar.length / 7) * 100}%`,
                        top: top + bar.lane * 24,
                        backgroundColor:
                          projectColors.get(bar.task.projectId) ??
                          colors.primary,
                        borderTopLeftRadius: bar.continuesBefore ? 0 : 5,
                        borderBottomLeftRadius: bar.continuesBefore ? 0 : 5,
                        borderTopRightRadius: bar.continuesAfter ? 0 : 5,
                        borderBottomRightRadius: bar.continuesAfter ? 0 : 5,
                      },
                    ]}
                  >
                    <Text numberOfLines={1} style={styles.barText}>
                      {bar.continuesBefore ? "‹ " : ""}
                      {bar.task.title}
                      {bar.continuesAfter ? " ›" : ""}
                    </Text>
                  </Pressable>
                ))}
              {hidden > 0 && (
                <Text style={[styles.more, { top: top + lanes * 24 }]}>
                  ほか{hidden}件 · 日付をタップして確認
                </Text>
              )}
            </View>
          );
        })}
      </View>
      <Text style={styles.hint}>
        開始から期限までの期間 · 日本時間 ·{" "}
        <Text style={styles.holidayHint}>赤い日付は祝日</Text>
      </Text>
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    navigation: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      marginBottom: 8,
    },
    title: {
      color: colors.foreground,
      fontSize: 16,
      fontWeight: "700",
      flex: 1,
    },
    arrow: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: "center",
      alignItems: "center",
    },
    link: { color: colors.primary, fontSize: 17 },
    table: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      overflow: "hidden",
      backgroundColor: colors.card,
    },
    weekdays: { flexDirection: "row", backgroundColor: colors.muted },
    weekday: {
      width: "14.285714%",
      textAlign: "center",
      color: colors.mutedForeground,
      fontSize: 12,
      paddingVertical: 10,
    },
    week: {
      position: "relative",
      borderTopWidth: 1,
      borderColor: colors.border,
    },
    days: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      flexDirection: "row",
    },
    day: {
      width: "14.285714%",
      alignItems: "center",
      borderRightWidth: 1,
      borderColor: colors.border,
      paddingTop: 4,
    },
    number: {
      color: colors.foreground,
      fontSize: 12,
      textAlign: "center",
      minWidth: 28,
      height: 28,
      paddingTop: 5,
      borderRadius: 14,
    },
    faded: { color: colors.faded },
    holiday: { backgroundColor: `${colors.destructive}12` },
    holidayNumber: { color: colors.destructive, fontWeight: "700" },
    holidayName: {
      color: colors.destructive,
      fontSize: 8,
      lineHeight: 11,
      paddingHorizontal: 1,
      maxWidth: "100%",
    },
    holidayHint: { color: colors.destructive },
    selected: { backgroundColor: colors.accent },
    today: {
      backgroundColor: colors.today,
      color: colors.foreground,
      fontWeight: "700",
    },
    dot: {
      width: 3,
      height: 3,
      borderRadius: 2,
      backgroundColor: colors.primary,
    },
    bar: {
      position: "absolute",
      height: 22,
      paddingHorizontal: 4,
      justifyContent: "center",
      borderWidth: 1,
      borderColor: colors.card,
    },
    barText: { fontSize: 10, color: "#fff", fontWeight: "600" },
    more: {
      position: "absolute",
      left: 8,
      color: colors.mutedForeground,
      fontSize: 10,
      paddingTop: 3,
    },
    hint: { color: colors.mutedForeground, fontSize: 11, marginTop: 10 },
  });
