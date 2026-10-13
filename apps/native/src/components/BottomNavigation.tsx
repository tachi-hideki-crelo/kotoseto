import type { Person } from "@taskroom/shared";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { HomeMode } from "../lib/home-link";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { Avatar } from "./Avatar";
import { MenuIcon } from "./MenuIcon";

type Section = "page" | "chat" | "notes" | "profile";
const sections = [
  { mode: "page", label: "ホーム" },
  { mode: "chat", label: "チャット" },
  { mode: "notes", label: "メモ" },
  { mode: "profile", label: "マイページ" },
] as const;

function SectionIcon({ section, color }: { section: Section; color: string }) {
  const line = { borderColor: color };
  return (
    <View
      style={iconStyles.frame}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      {section === "page" ? (
        <>
          <View style={[iconStyles.roof, line]} />
          <View style={[iconStyles.house, line]} />
          <View style={[iconStyles.door, line]} />
        </>
      ) : section === "chat" ? (
        <>
          <View style={[iconStyles.bubble, line]} />
          <View style={[iconStyles.tail, line]} />
          <View style={[iconStyles.chatLine, { backgroundColor: color }]} />
        </>
      ) : section === "notes" ? (
        <>
          <View style={[iconStyles.paper, line]} />
          {[7, 11, 15].map((top) => (
            <View
              key={top}
              style={[iconStyles.noteLine, { top, backgroundColor: color }]}
            />
          ))}
        </>
      ) : (
        <MenuIcon kind="profile" color={color} />
      )}
    </View>
  );
}

export function BottomNavigation({
  mode,
  unread,
  disabled,
  canAdd,
  onSelect,
  onAdd,
  person,
}: {
  mode: HomeMode | "profile";
  unread: number;
  disabled: boolean;
  canAdd: boolean;
  onSelect: (section: Section) => void;
  onAdd: () => void;
  person?: Pick<Person, "id" | "name" | "image">;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const selected =
    mode === "profile" || mode === "history"
      ? "profile"
      : mode === "chat" || mode === "notes"
        ? mode
        : "page";
  const addButton = (
    <Pressable
      key="add"
      accessibilityRole="button"
      accessibilityLabel="タスクを追加"
      accessibilityState={{ disabled: disabled || !canAdd }}
      disabled={disabled || !canAdd}
      onPress={onAdd}
      style={({ pressed }) => [
        styles.item,
        (disabled || !canAdd) && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.addCircle} accessible={false}>
        <View style={styles.plusHorizontal} />
        <View style={styles.plusVertical} />
      </View>
    </Pressable>
  );
  return (
    <SafeAreaView
      edges={["bottom"]}
      style={styles.bar}
      testID="bottom-navigation"
    >
      <View style={styles.row}>
        {sections.flatMap((section, index) => {
          const active = selected === section.mode;
          const color = active ? colors.primary : colors.mutedForeground;
          const button = (
            <Pressable
              key={section.mode}
              accessibilityRole="tab"
              accessibilityLabel={
                section.mode === "chat" && unread > 0
                  ? `チャット、未読${unread}件`
                  : section.label
              }
              accessibilityState={{ selected: active, disabled }}
              disabled={disabled}
              onPress={() => onSelect(section.mode)}
              style={({ pressed }) => [
                styles.item,
                disabled && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.icon, active && styles.activeIcon]}>
                {section.mode === "profile" && person ? (
                  <Avatar person={person} size={26} />
                ) : (
                  <SectionIcon section={section.mode} color={color} />
                )}
                {section.mode === "chat" && unread > 0 && (
                  <Text
                    accessible={false}
                    importantForAccessibility="no-hide-descendants"
                    style={styles.badge}
                  >
                    {unread > 99 ? "99+" : unread}
                  </Text>
                )}
              </View>
              <Text style={[styles.label, { color }]}>{section.label}</Text>
            </Pressable>
          );
          return index === 2 ? [addButton, button] : [button];
        })}
      </View>
    </SafeAreaView>
  );
}

const iconStyles = StyleSheet.create({
  frame: { width: 24, height: 24 },
  roof: {
    position: "absolute",
    width: 16,
    height: 16,
    top: 2,
    left: 4,
    borderTopWidth: 2,
    borderLeftWidth: 2,
    transform: [{ rotate: "45deg" }],
    borderRadius: 2,
  },
  house: {
    position: "absolute",
    top: 11,
    left: 3,
    width: 18,
    height: 12,
    borderLeftWidth: 2,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    borderRadius: 2,
  },
  door: {
    position: "absolute",
    top: 15,
    left: 9,
    width: 6,
    height: 8,
    borderWidth: 2,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  bubble: {
    position: "absolute",
    top: 2,
    left: 1,
    width: 22,
    height: 17,
    borderWidth: 2,
    borderRadius: 6,
  },
  tail: {
    position: "absolute",
    top: 18,
    left: 5,
    height: 5,
    borderLeftWidth: 2,
    transform: [{ rotate: "35deg" }],
  },
  chatLine: {
    position: "absolute",
    top: 9,
    left: 7,
    width: 10,
    height: 2,
    borderRadius: 1,
  },
  paper: {
    position: "absolute",
    top: 1,
    left: 3,
    width: 18,
    height: 22,
    borderWidth: 2,
    borderRadius: 3,
  },
  noteLine: {
    position: "absolute",
    left: 7,
    width: 10,
    height: 2,
    borderRadius: 1,
  },
});

function createStyles(colors: AppColors) {
  return StyleSheet.create({
    bar: {
      flexShrink: 0,
      backgroundColor: colors.card,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    row: { flexDirection: "row", alignItems: "stretch" },
    item: {
      flex: 1,
      minWidth: 0,
      minHeight: 68,
      paddingVertical: 7,
      paddingHorizontal: 2,
      alignItems: "center",
      justifyContent: "center",
      gap: 3,
    },
    icon: {
      alignItems: "center",
      justifyContent: "center",
      width: 42,
      height: 30,
      borderRadius: 12,
    },
    activeIcon: { backgroundColor: colors.secondary },
    label: { fontSize: 11, fontWeight: "600", textAlign: "center" },
    addCircle: {
      alignItems: "center",
      justifyContent: "center",
      width: 46,
      height: 46,
      borderRadius: 23,
      backgroundColor: colors.primary,
    },
    plusHorizontal: {
      width: 22,
      height: 2,
      borderRadius: 1,
      backgroundColor: colors.primaryForeground,
    },
    plusVertical: {
      position: "absolute",
      width: 2,
      height: 22,
      borderRadius: 1,
      backgroundColor: colors.primaryForeground,
    },
    badge: {
      position: "absolute",
      top: -2,
      right: -4,
      minWidth: 17,
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 9,
      backgroundColor: colors.destructive,
      color: colors.background,
      fontSize: 10,
      fontWeight: "700",
      textAlign: "center",
    },
    pressed: { backgroundColor: colors.secondary },
    disabled: { opacity: 0.45 },
  });
}
