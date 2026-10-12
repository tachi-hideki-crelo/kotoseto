import {
  nextRecurrenceIndex,
  RECURRENCE_LABELS,
  type RecurrenceRule,
  recurrenceDates,
  type TaskFields,
  tokyoDate,
} from "@taskroom/shared";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";

export function RecurrenceFields({
  value,
  onChange,
  anchor,
  disabled,
}: {
  value: RecurrenceRule | null;
  onChange: (value: RecurrenceRule | null) => void;
  anchor: Pick<TaskFields, "dueDate" | "dueAt">;
  disabled: boolean;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [count, setCount] = useState(String(value?.interval ?? 1));
  const [advance, setAdvance] = useState(String(value?.advanceDays ?? 0));
  const index = value ? nextRecurrenceIndex(anchor, value, tokyoDate()) : null;
  const next =
    value && index !== null ? recurrenceDates(anchor, value, index) : null;
  return (
    <View style={styles.section}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: Boolean(value), disabled }}
        disabled={disabled}
        onPress={() => {
          setCount("1");
          setAdvance("0");
          onChange(
            value ? null : { unit: "month", interval: 1, advanceDays: 0 },
          );
        }}
        style={styles.toggle}
      >
        <Text style={styles.toggleText}>
          {value ? "☑" : "☐"} 定期タスクにする
        </Text>
      </Pressable>
      {value && (
        <>
          <Text style={styles.label}>繰り返し間隔</Text>
          <View style={styles.options}>
            {Object.entries(RECURRENCE_LABELS).map(([unit, label]) => (
              <Pressable
                key={unit}
                disabled={disabled}
                accessibilityRole="radio"
                accessibilityState={{ checked: value.unit === unit, disabled }}
                onPress={() => {
                  if (unit === "year") setCount("1");
                  onChange({
                    ...value,
                    unit: unit as RecurrenceRule["unit"],
                    interval: unit === "year" ? 1 : value.interval,
                  });
                }}
                style={[styles.option, value.unit === unit && styles.selected]}
              >
                <Text style={styles.text}>
                  {unit === "year" ? "1年ごと" : label}
                </Text>
              </Pressable>
            ))}
          </View>
          {value.unit !== "year" && (
            <TextInput
              accessibilityLabel="繰り返し間隔の数"
              keyboardType="number-pad"
              style={styles.input}
              value={count}
              editable={!disabled}
              maxLength={3}
              onChangeText={(text) => {
                if (!/^\d{0,3}$/.test(text)) return;
                setCount(text);
                onChange({
                  ...value,
                  interval: text ? Number(text) : Number.NaN,
                });
              }}
            />
          )}
          <Text style={styles.label}>
            期限の何日前に追加するか（0〜365日前）
          </Text>
          <TextInput
            accessibilityLabel="期限の何日前に追加"
            keyboardType="number-pad"
            style={styles.input}
            value={advance}
            editable={!disabled}
            maxLength={3}
            onChangeText={(text) => {
              if (!/^\d{0,3}$/.test(text)) return;
              setAdvance(text);
              onChange({
                ...value,
                advanceDays: text ? Number(text) : Number.NaN,
              });
            }}
          />
          <Text style={styles.hint}>
            初回はすぐに作成します。2回目以降は未着手で自動追加されます。添付ファイルは初回のタスクに保存されます。
          </Text>
          <Text style={styles.hint} accessibilityLiveRegion="polite">
            {next
              ? `次回の期限：${next.deadlineDay.replaceAll("-", "/")}\n追加予定：${next.addDate.replaceAll("-", "/")}（日本時間）`
              : "初回の期限と繰り返しを指定すると、次回の追加予定を確認できます。"}
          </Text>
        </>
      )}
    </View>
  );
}
const createStyles = (c: AppColors) =>
  StyleSheet.create({
    section: {
      padding: 14,
      gap: 10,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 14,
      backgroundColor: c.secondary,
    },
    toggle: { paddingVertical: 8 },
    toggleText: { color: c.foreground, fontWeight: "700", fontSize: 15 },
    label: { color: c.foreground, fontWeight: "600" },
    text: { color: c.foreground },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    option: {
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
    },
    selected: { borderColor: c.primary, backgroundColor: c.accent },
    input: {
      padding: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.input,
      color: c.foreground,
      backgroundColor: c.card,
    },
    hint: { color: c.mutedForeground, fontSize: 12, lineHeight: 19 },
  });
