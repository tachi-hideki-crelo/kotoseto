import type { ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sheetTopPadding } from "../lib/keyboard-safe-area";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useKeyboardVisible } from "../lib/use-keyboard-visible";
export function ModalSheet({
  title,
  visible,
  onClose,
  children,
}: {
  title: string;
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { styles } = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={[
          styles.overlay,
          { paddingTop: sheetTopPadding(insets.top, keyboardVisible) },
        ]}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityRole="button"
          accessibilityLabel={`${title}を閉じる`}
          onPress={onClose}
        />
        <View style={styles.panel} accessibilityViewIsModal>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="閉じる"
              style={styles.close}
              onPress={onClose}
            >
              <Text style={styles.closeText}>×</Text>
            </Pressable>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: 16,
      backgroundColor: "rgba(17,20,35,0.5)",
    },
    panel: {
      width: "100%",
      maxWidth: 560,
      maxHeight: "90%",
      backgroundColor: colors.card,
      borderRadius: 22,
      overflow: "hidden",
      flexShrink: 1,
    },
    header: {
      padding: 16,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    title: {
      color: colors.foreground,
      fontSize: 18,
      fontWeight: "700",
      flexShrink: 1,
    },
    close: {
      width: 44,
      height: 44,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.muted,
    },
    closeText: { color: colors.foreground, fontSize: 25 },
  });
