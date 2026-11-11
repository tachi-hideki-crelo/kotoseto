import { useState } from "react";
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import {
  formatTimeInput,
  normalizeTimeInput,
  timeParts,
} from "../lib/time-input";

const hours = Array.from({ length: 24 }, (_, index) => index);
const minutes = Array.from({ length: 12 }, (_, index) => index * 5);
const two = (value: number) => String(value).padStart(2, "0");

// A time can be typed ("1830" becomes 18:30) or picked from the hour/minute lists.
export function TimeField({
  value,
  onChange,
  disabled,
  label = "時刻",
}: {
  value: string;
  onChange: (time: string) => void;
  disabled: boolean;
  label?: string;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ hour: 9, minute: 0 });
  const selected = normalizeTimeInput(value);
  return (
    <>
      <View style={styles.row}>
        <TextInput
          accessibilityLabel={`${label}（HH:mm）`}
          style={[styles.input, disabled && styles.disabled]}
          value={value}
          onChangeText={(text) => onChange(formatTimeInput(text))}
          onBlur={() => {
            const next = normalizeTimeInput(value);
            if (next && next !== value) onChange(next);
          }}
          editable={!disabled}
          keyboardType="number-pad"
          placeholder="HH:mm"
          maxLength={5}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}を一覧から選択`}
          disabled={disabled}
          onPress={() => {
            Keyboard.dismiss();
            setDraft(timeParts(value));
            setOpen(true);
          }}
          style={[styles.pick, disabled && styles.disabled]}
        >
          <Text style={styles.link}>選択 ›</Text>
        </Pressable>
        {Boolean(value) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${label}をクリア`}
            disabled={disabled}
            onPress={() => onChange("")}
            style={[styles.pick, disabled && styles.disabled]}
          >
            <Text style={styles.link}>クリア</Text>
          </Pressable>
        )}
      </View>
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
            accessibilityLabel="時刻選択を閉じる"
            onPress={() => setOpen(false)}
          />
          <View style={styles.panel} accessibilityViewIsModal>
            <Text accessibilityRole="header" style={styles.heading}>
              {label}を選択
            </Text>
            <View style={styles.columns}>
              <ScrollView style={styles.column}>
                {hours.map((hour) => (
                  <Pressable
                    key={hour}
                    accessibilityRole="button"
                    accessibilityLabel={`${hour}時`}
                    accessibilityState={{ selected: draft.hour === hour }}
                    onPress={() =>
                      setDraft((current) => ({ ...current, hour }))
                    }
                    style={[styles.cell, draft.hour === hour && styles.active]}
                  >
                    <Text
                      style={
                        draft.hour === hour ? styles.activeText : styles.text
                      }
                    >
                      {two(hour)}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
              <Text style={styles.colon}>:</Text>
              <ScrollView style={styles.column}>
                {minutes.map((minute) => (
                  <Pressable
                    key={minute}
                    accessibilityRole="button"
                    accessibilityLabel={`${minute}分`}
                    accessibilityState={{ selected: draft.minute === minute }}
                    onPress={() =>
                      setDraft((current) => ({ ...current, minute }))
                    }
                    style={[
                      styles.cell,
                      draft.minute === minute && styles.active,
                    ]}
                  >
                    <Text
                      style={
                        draft.minute === minute
                          ? styles.activeText
                          : styles.text
                      }
                    >
                      {two(minute)}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
            <Text style={styles.hint}>
              5分刻み以外の時刻は、入力欄に直接入力してください。
              {selected ? `（現在 ${selected}）` : ""}
            </Text>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setOpen(false)}
                style={styles.action}
              >
                <Text style={styles.link}>キャンセル</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  onChange(`${two(draft.hour)}:${two(draft.minute)}`);
                  setOpen(false);
                }}
                style={[styles.action, styles.confirm]}
              >
                <Text style={styles.confirmText}>決定</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    input: {
      flex: 1,
      color: colors.foreground,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 12,
      minHeight: 48,
      fontSize: 15,
    },
    pick: {
      minHeight: 48,
      paddingHorizontal: 12,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
      backgroundColor: colors.secondary,
    },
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
      width: "100%",
      maxWidth: 360,
      backgroundColor: colors.card,
      borderRadius: 20,
      padding: 16,
    },
    heading: { color: colors.foreground, fontSize: 17, fontWeight: "700" },
    columns: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      marginTop: 12,
    },
    column: { maxHeight: 240, flexGrow: 0, width: 96 },
    colon: { color: colors.foreground, fontSize: 22, fontWeight: "700" },
    cell: {
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
    },
    active: { backgroundColor: colors.primary },
    text: { color: colors.foreground, fontSize: 18 },
    activeText: {
      color: colors.primaryForeground,
      fontSize: 18,
      fontWeight: "700",
    },
    hint: {
      color: colors.mutedForeground,
      fontSize: 12,
      lineHeight: 18,
      marginTop: 10,
    },
    actions: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: 8,
      marginTop: 12,
    },
    action: {
      flex: 1,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
      backgroundColor: colors.secondary,
    },
    confirm: { backgroundColor: colors.primary },
    confirmText: {
      color: colors.primaryForeground,
      fontSize: 14,
      fontWeight: "700",
    },
  });
