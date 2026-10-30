import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";

import { MenuIcon, type MenuIconName } from "./MenuIcon";

export { MenuIcon } from "./MenuIcon";

export function SettingsRow({
  icon,
  title,
  description,
  onPress,
  disabled = false,
}: {
  icon: MenuIconName;
  title: string;
  description: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={description}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <View style={styles.icon}>
        <MenuIcon kind={icon} color={colors.primary} />
      </View>
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
      </View>
      <Text style={styles.chevron} accessible={false}>
        ›
      </Text>
    </Pressable>
  );
}
/** A row that only shows information: not pressable, no chevron. */
export function SettingsInfoRow({
  icon,
  title,
  description,
}: {
  icon: MenuIconName;
  title: string;
  description: string;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  return (
    <View
      accessible
      accessibilityLabel={title}
      accessibilityValue={{ text: description }}
      style={styles.row}
    >
      <View style={styles.icon}>
        <MenuIcon kind={icon} color={colors.primary} />
      </View>
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
      </View>
    </View>
  );
}
export function SettingsHeader({
  title,
  fallback = "/",
  onBack,
}: {
  title: string;
  fallback?: "/" | "/settings";
  onBack?: () => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  return (
    <View style={styles.header}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="戻る"
        onPress={
          onBack ??
          (() => {
            if (router.canGoBack()) router.back();
            else router.replace(fallback);
          })
        }
        style={styles.back}
      >
        <Text style={styles.backArrow}>‹</Text>
      </Pressable>
      <Text accessibilityRole="header" style={styles.pageTitle}>
        {title}
      </Text>
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      padding: 12,
    },
    back: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    backArrow: { color: colors.foreground, fontSize: 36, lineHeight: 40 },
    pageTitle: { color: colors.foreground, fontSize: 22, fontWeight: "700" },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 14,
      minHeight: 84,
      paddingVertical: 14,
      paddingHorizontal: 8,
      borderRadius: 14,
    },
    icon: { backgroundColor: colors.secondary, padding: 10, borderRadius: 14 },
    copy: { flex: 1, gap: 5 },
    title: { color: colors.foreground, fontSize: 16, fontWeight: "600" },
    description: {
      color: colors.mutedForeground,
      fontSize: 12,
      lineHeight: 19,
    },
    chevron: {
      color: colors.mutedForeground,
      fontSize: 26,
      paddingHorizontal: 2,
    },
    pressed: { backgroundColor: colors.secondary },
    disabled: { opacity: 0.45 },
  });
