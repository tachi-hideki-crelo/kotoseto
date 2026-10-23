import { StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import type { WidgetPayload } from "../lib/widgets-data";

export function WidgetPreview({
  slot,
}: {
  slot: WidgetPayload["slots"][number];
}) {
  const { styles } = useThemedStyles(createStyles);
  const weeks = Array.from({ length: slot.days.length / 7 }, (_, index) =>
    slot.days.slice(index * 7, index * 7 + 7),
  );
  return (
    <View
      style={styles.preview}
      accessibilityLabel={`表示枠${slot.slot}の保存済みプレビュー`}
    >
      {slot.kind === "calendar" && slot.name ? (
        <Text style={styles.name} numberOfLines={1}>
          {slot.name}
        </Text>
      ) : null}
      <Text style={styles.title}>
        {slot.kind === "calendar" ? slot.monthLabel : slot.title}
      </Text>
      {slot.kind === "calendar" ? (
        <View style={styles.calendar}>
          <View style={styles.week}>
            {["月", "火", "水", "木", "金", "土", "日"].map((label) => (
              <Text key={label} style={styles.weekday}>
                {label}
              </Text>
            ))}
          </View>
          {weeks.map((week) => (
            <View key={week[0].date} style={styles.week}>
              {week.map((day) => (
                <View
                  key={day.date}
                  style={[styles.day, !day.inMonth && styles.outsideDay]}
                  accessibilityLabel={`${day.date}${day.count > 0 ? "、タスクあり" : ""}`}
                >
                  <Text
                    style={[
                      styles.date,
                      !day.inMonth && styles.outsideDate,
                      day.isToday && styles.today,
                    ]}
                  >
                    {day.label}
                  </Text>
                  <View style={[styles.dot, day.count === 0 && styles.noDot]} />
                </View>
              ))}
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.tasks}>
          {slot.tasks.slice(0, 3).map((task) => (
            <Text key={task.id} style={styles.task} numberOfLines={1}>
              □ {task.title}
              {task.priorityLabel ? `  優先度 ${task.priorityLabel}` : ""}
              {task.dueLabel ? `  ${task.dueLabel}` : ""}
            </Text>
          ))}
          {!slot.tasks.length && (
            <Text style={styles.condition}>表示するタスクはありません</Text>
          )}
        </View>
      )}
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    preview: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 16,
      padding: 14,
      gap: 6,
    },
    title: { color: colors.foreground, fontWeight: "700", fontSize: 16 },
    name: { color: colors.mutedForeground, fontWeight: "700", fontSize: 12 },
    condition: { color: colors.mutedForeground, fontSize: 11 },
    tasks: { gap: 5, marginTop: 4 },
    task: { color: colors.foreground, fontSize: 13 },
    calendar: {
      borderTopWidth: 1,
      borderLeftWidth: 1,
      borderColor: colors.border,
    },
    week: { flexDirection: "row" },
    weekday: {
      flex: 1,
      textAlign: "center",
      color: colors.mutedForeground,
      fontSize: 11,
      paddingVertical: 8,
      borderRightWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    day: {
      flex: 1,
      alignItems: "center",
      minHeight: 43,
      paddingVertical: 4,
      backgroundColor: colors.card,
      borderRightWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    outsideDay: { backgroundColor: colors.muted },
    date: {
      color: colors.foreground,
      fontSize: 12,
      width: 24,
      height: 24,
      lineHeight: 24,
      textAlign: "center",
    },
    outsideDate: { color: colors.faded },
    today: {
      backgroundColor: colors.today,
      borderRadius: 12,
      fontWeight: "700",
    },
    dot: {
      width: 5,
      height: 5,
      borderRadius: 3,
      backgroundColor: colors.primary,
    },
    noDot: { backgroundColor: "transparent" },
  });
