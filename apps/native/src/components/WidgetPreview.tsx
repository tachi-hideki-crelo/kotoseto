import { StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { type WidgetPayload, widgetBarSegments } from "../lib/widgets-data";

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
              {/* Drawn after the cells so the bars sit on top of them. */}
              {widgetBarSegments(
                slot.ranges,
                week.map((day) => day.date),
                2,
              ).map((bar) => (
                <View
                  key={`${bar.lane}-${bar.from}`}
                  accessibilityLabel="開始から期限までの期間"
                  style={[
                    styles.barSlot,
                    {
                      left: `${(bar.from / 7) * 100}%`,
                      width: `${((bar.to - bar.from + 1) / 7) * 100}%`,
                      bottom: 2 + bar.lane * 5,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.bar,
                      bar.done && styles.doneBar,
                      bar.starts && styles.barStart,
                      bar.ends && styles.barEnd,
                    ]}
                  />
                </View>
              ))}
            </View>
          ))}
        </View>
      ) : slot.kind === "notes" ? (
        <View style={styles.tasks}>
          {slot.addButton && <Text style={styles.addNote}>＋ メモを追加</Text>}
          {slot.notes.slice(0, 3).map((note) => (
            <View key={note.id}>
              <Text style={styles.task} numberOfLines={1}>
                {note.title}
              </Text>
              {note.preview ? (
                <Text style={styles.condition} numberOfLines={1}>
                  {note.preview}
                </Text>
              ) : null}
            </View>
          ))}
          {!slot.notes.length && (
            <Text style={styles.condition}>メモはありません</Text>
          )}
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
    addNote: { color: colors.primary, fontSize: 13, fontWeight: "700" },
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
    barSlot: { position: "absolute", height: 3 },
    bar: { flex: 1, backgroundColor: colors.primary, opacity: 0.75 },
    doneBar: { opacity: 0.3 },
    barStart: {
      borderTopLeftRadius: 2,
      borderBottomLeftRadius: 2,
      marginLeft: 3,
    },
    barEnd: {
      borderTopRightRadius: 2,
      borderBottomRightRadius: 2,
      marginRight: 3,
    },
  });
