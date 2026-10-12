import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { ModalSheet } from "./ModalSheet";

export function ConfirmActionSheet({
  title,
  visible,
  children,
  confirmText,
  busy,
  disabled = false,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  visible: boolean;
  children: ReactNode;
  confirmText: string;
  busy: boolean;
  disabled?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  return (
    <ModalSheet
      title={title}
      visible={visible}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <View style={styles.content}>
        {children}
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            style={styles.button}
            onPress={onClose}
          >
            <Text style={styles.link}>キャンセル</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy || disabled}
            style={[
              styles.button,
              styles.danger,
              (busy || disabled) && styles.disabled,
            ]}
            onPress={onConfirm}
          >
            <Text style={styles.dangerText}>
              {busy ? "処理中…" : confirmText}
            </Text>
          </Pressable>
        </View>
      </View>
    </ModalSheet>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    content: { padding: 20, gap: 18 },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
    button: {
      padding: 14,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
    },
    danger: {
      backgroundColor: colors.destructive,
      borderColor: colors.destructive,
    },
    dangerText: { color: "#fff", fontWeight: "700", fontSize: 15 },
    link: { color: colors.primary, fontWeight: "700", fontSize: 15 },
    disabled: { opacity: 0.5 },
    error: { color: colors.destructive, lineHeight: 22 },
  });
