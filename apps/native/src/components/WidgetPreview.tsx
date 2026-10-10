import { StyleSheet, Text, View } from "react-native";
import type { WidgetPayload } from "../lib/widgets-data";

export function WidgetPreview({
  slot,
}: {
  slot: WidgetPayload["slots"][number];
}) {
  const weeks = Array.from({ length: slot.days.length / 7 }, (_, index) =>
    slot.days.slice(index * 7, index * 7 + 7),
  );
  return (
    <View
      style={styles.preview}
      accessibilityLabel={`表示枠${slot.slot}の保存済みプレビュー`}
    >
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

const styles = StyleSheet.create({
  preview: {
    backgroundColor: "#faf8ff",
    borderColor: "#e3dcf6",
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 6,
  },
  title: { color: "#29334f", fontWeight: "700", fontSize: 16 },
  condition: { color: "#59647e", fontSize: 11 },
  tasks: { gap: 5, marginTop: 4 },
  task: { color: "#29334f", fontSize: 13 },
  calendar: { borderTopWidth: 1, borderLeftWidth: 1, borderColor: "#e3dcf6" },
  week: { flexDirection: "row" },
  weekday: {
    flex: 1,
    textAlign: "center",
    color: "#59647e",
    fontSize: 11,
    paddingVertical: 8,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#e3dcf6",
  },
  day: {
    flex: 1,
    alignItems: "center",
    minHeight: 43,
    paddingVertical: 4,
    backgroundColor: "#faf8ff",
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#e3dcf6",
  },
  outsideDay: { backgroundColor: "#f2eff8" },
  date: {
    color: "#29334f",
    fontSize: 12,
    width: 24,
    height: 24,
    lineHeight: 24,
    textAlign: "center",
  },
  outsideDate: { color: "#9395a9" },
  today: { backgroundColor: "#d8c8ff", borderRadius: 12, fontWeight: "700" },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: "#7558cf" },
  noDot: { backgroundColor: "transparent" },
});
