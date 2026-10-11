import type { Project } from "@taskroom/shared";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { HomeMode } from "../lib/home-link";
import { type AppColors, useThemedStyles } from "../lib/theme";

export function ProjectSelector({
  mode,
  projects,
  selectedId,
  disabled,
  canCreate,
  onSelect,
  onCreate,
}: {
  mode: HomeMode;
  projects: Project[];
  selectedId: string | null;
  disabled: boolean;
  canCreate: boolean;
  onSelect: (id: string | null) => void;
  onCreate: () => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  // Chat has its own project picker with unread counts. Every task view,
  // including the initial page, must keep its project selection available.
  if (mode === "chat") return null;
  return (
    <ScrollView
      horizontal
      accessibilityLabel="プロジェクト選択"
      showsHorizontalScrollIndicator={false}
      style={styles.scroll}
      contentContainerStyle={styles.chips}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="すべてのプロジェクトを選択"
        accessibilityState={{ selected: selectedId === null, disabled }}
        disabled={disabled}
        onPress={() => onSelect(null)}
        style={[
          styles.chip,
          selectedId === null && styles.active,
          disabled && styles.disabled,
        ]}
      >
        <Text style={selectedId === null ? styles.activeText : styles.text}>
          すべて
        </Text>
      </Pressable>
      {projects.map((project) => {
        const selected = selectedId === project.id;
        return (
          <Pressable
            key={project.id}
            accessibilityRole="button"
            accessibilityLabel={`${project.name}を選択`}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onSelect(project.id)}
            style={[
              styles.chip,
              selected && styles.active,
              disabled && styles.disabled,
            ]}
          >
            <View style={[styles.dot, { backgroundColor: project.color }]} />
            <Text style={selected ? styles.activeText : styles.text}>
              {project.emoji ? `${project.emoji} ` : ""}
              {project.name}
            </Text>
          </Pressable>
        );
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="プロジェクトを作成"
        accessibilityState={{ disabled: disabled || !canCreate }}
        disabled={disabled || !canCreate}
        onPress={onCreate}
        style={[styles.chip, (disabled || !canCreate) && styles.disabled]}
      >
        <Text style={styles.link}>＋ 作成</Text>
      </Pressable>
    </ScrollView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    scroll: { flexGrow: 0 },
    chips: { paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
    chip: {
      minHeight: 44,
      flexDirection: "row",
      gap: 6,
      alignItems: "center",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 22,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    active: { backgroundColor: colors.primary, borderColor: colors.primary },
    text: { color: colors.foreground, fontSize: 13 },
    activeText: {
      color: colors.primaryForeground,
      fontSize: 13,
      fontWeight: "700",
    },
    link: { color: colors.primary, fontSize: 13 },
    dot: { width: 9, height: 9, borderRadius: 5 },
    disabled: { opacity: 0.45 },
  });
