import {
  calendarDateGrid,
  shiftCalendarMonth,
  tokyoDate,
  validDateOnly,
} from "@taskroom/shared";
import { useState } from "react";
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";

export function DateField({
  value,
  onChange,
  disabled,
  label = "期限の日付を選択",
}: {
  value: string;
  onChange: (date: string) => void;
  disabled: boolean;
  label?: string;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(tokyoDate().slice(0, 7));
  const today = tokyoDate();
  const monthLabel = `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月`;
  function select(date: string) {
    onChange(date);
    setOpen(false);
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}${value ? `、${value}` : ""}`}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss();
          setMonth((validDateOnly(value) ? value : today).slice(0, 7));
          setOpen(true);
        }}
        style={[styles.field, disabled && styles.disabled]}
      >
        <Text style={value ? styles.value : styles.placeholder}>
          {value
            ? `${Number(value.slice(0, 4))}年${Number(value.slice(5, 7))}月${Number(value.slice(8))}日`
            : "カレンダーで選択"}
        </Text>
        <Text style={styles.link}>選択 ›</Text>
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="日付選択を閉じる"
            onPress={() => setOpen(false)}
          />
          <ScrollView
            style={styles.panel}
            contentContainerStyle={styles.content}
            accessibilityViewIsModal
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.headingRow}>
              <Text accessibilityRole="header" style={styles.heading}>
                {label}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="閉じる"
                onPress={() => setOpen(false)}
                style={styles.arrow}
              >
                <Text style={styles.arrowText}>×</Text>
              </Pressable>
            </View>
            <View style={styles.monthRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="前の月"
                onPress={() =>
                  setMonth((value) => shiftCalendarMonth(value, -1))
                }
                style={styles.arrow}
              >
                <Text style={styles.arrowText}>‹</Text>
              </Pressable>
              <Text style={styles.month} accessibilityLiveRegion="polite">
                {monthLabel}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="次の月"
                onPress={() =>
                  setMonth((value) => shiftCalendarMonth(value, 1))
                }
                style={styles.arrow}
              >
                <Text style={styles.arrowText}>›</Text>
              </Pressable>
            </View>
            <View style={styles.weekdays}>
              {["月", "火", "水", "木", "金", "土", "日"].map((day) => (
                <Text key={day} style={styles.weekday}>
                  {day}
                </Text>
              ))}
            </View>
            <View style={styles.grid}>
              {calendarDateGrid(month).map((date) => (
                <Pressable
                  key={date}
                  accessibilityRole="button"
                  accessibilityLabel={`${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`}
                  accessibilityState={{ selected: date === value }}
                  style={[
                    styles.day,
                    date === today && styles.today,
                    date === value && styles.selected,
                  ]}
                  onPress={() => select(date)}
                >
                  <Text
                    style={[
                      styles.dayText,
                      !date.startsWith(month) && styles.outsideMonth,
                      date === value && styles.selectedText,
                    ]}
                  >
                    {Number(date.slice(8))}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => select(today)}
                style={styles.action}
              >
                <Text style={styles.link}>今日を選ぶ</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => select("")}
                style={styles.action}
              >
                <Text style={styles.link}>日付をクリア</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    field: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 12,
      padding: 12,
      minHeight: 48,
    },
    value: { color: colors.foreground, fontSize: 15 },
    placeholder: { color: colors.mutedForeground, fontSize: 15 },
    link: { color: colors.primary, fontSize: 14, fontWeight: "700" },
    disabled: { opacity: 0.45 },
    overlay: {
      flex: 1,
      backgroundColor: "rgba(17,20,35,0.5)",
      justifyContent: "center",
      alignItems: "center",
      padding: 12,
    },
    panel: {
      flexGrow: 0,
      width: "100%",
      maxWidth: 460,
      maxHeight: "90%",
      backgroundColor: colors.card,
      borderRadius: 20,
    },
    content: { padding: 12 },
    headingRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    heading: { color: colors.foreground, fontSize: 17, fontWeight: "700" },
    monthRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginVertical: 10,
    },
    month: { color: colors.foreground, fontSize: 18, fontWeight: "700" },
    arrow: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
      backgroundColor: colors.muted,
    },
    arrowText: { color: colors.foreground, fontSize: 25 },
    weekdays: { flexDirection: "row", marginBottom: 6 },
    weekday: {
      width: "14.285714%",
      textAlign: "center",
      color: colors.mutedForeground,
      fontSize: 13,
      paddingVertical: 8,
    },
    grid: { flexDirection: "row", flexWrap: "wrap" },
    day: {
      width: "14.285714%",
      minHeight: 46,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    dayText: { color: colors.foreground, fontSize: 16 },
    outsideMonth: { color: colors.faded },
    today: { backgroundColor: colors.secondary },
    selected: { backgroundColor: colors.primary },
    selectedText: { color: colors.primaryForeground, fontWeight: "700" },
    actions: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: 8,
      marginTop: 12,
    },
    action: {
      padding: 12,
      minHeight: 44,
      borderRadius: 12,
      backgroundColor: colors.secondary,
    },
  });
