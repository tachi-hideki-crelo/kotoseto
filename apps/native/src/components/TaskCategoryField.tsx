import {
  categoriesInProject,
  MAX_PROJECT_CATEGORIES,
  MAX_TASK_CATEGORIES,
  type TaskCategory,
  togglePickedCategory,
} from "@taskroom/shared";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { CategorySheet } from "./CategorySheet";

/** The categories of one project to choose up to three from, and to add to. */
export function TaskCategoryField({
  projectId,
  picked,
  onPick,
  disabled,
}: {
  projectId: string;
  // As chosen, also of a project chosen before; see categoriesInProject.
  picked: string[];
  onPick: (picked: string[]) => void;
  disabled: boolean;
}) {
  const { styles } = useThemedStyles(createStyles);
  const categories = useWorkspace().data?.categories ?? [];
  const [adding, setAdding] = useState(false);
  const own = categories.filter((category) => category.projectId === projectId);
  const { ids, missing, over } = categoriesInProject(
    picked,
    categories,
    projectId,
  );
  const names = (list: TaskCategory[]) =>
    list.map(({ name }) => `「${name}」`).join("");
  const full =
    own.filter(({ id }) => ids.includes(id)).length >= MAX_TASK_CATEGORIES;
  return (
    <View>
      <Text style={styles.label}>カテゴリ（{MAX_TASK_CATEGORIES}つまで）</Text>
      <View style={styles.options}>
        {own.map((category) => {
          const chosen = ids.includes(category.id);
          const off = disabled || (full && !chosen);
          return (
            <Pressable
              key={category.id}
              accessibilityRole="checkbox"
              accessibilityLabel={category.name}
              accessibilityState={{ checked: chosen, disabled: off }}
              disabled={off}
              onPress={() =>
                onPick(
                  togglePickedCategory(
                    picked,
                    category.id,
                    categories,
                    projectId,
                  ),
                )
              }
              style={[
                styles.option,
                chosen && {
                  borderColor: category.color,
                  backgroundColor: `${category.color}24`,
                },
                full && !chosen && styles.off,
              ]}
            >
              <Text style={[styles.text, chosen && styles.chosen]}>
                {category.emoji} {category.name}
                {chosen ? " ✓" : ""}
              </Text>
            </Pressable>
          );
        })}
        {own.length < MAX_PROJECT_CATEGORIES && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="カテゴリを新しく作る"
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={() => setAdding(true)}
            style={[styles.option, styles.add]}
          >
            <Text style={styles.addText}>＋ 新しく作る</Text>
          </Pressable>
        )}
      </View>
      {full && !over.length && (
        <Text accessibilityLiveRegion="polite" style={styles.note}>
          カテゴリは{MAX_TASK_CATEGORIES}
          つまで付けられます。ほかのものを付けるには、どれかを外してください。
        </Text>
      )}
      {missing.length > 0 && (
        <Text accessibilityLiveRegion="polite" style={styles.note}>
          {names(missing)}は、選んだプロジェクトに無いため外れます。
        </Text>
      )}
      {over.length > 0 && (
        <Text accessibilityLiveRegion="polite" style={styles.note}>
          {names(over)}は、{MAX_TASK_CATEGORIES}
          つを超えるため付きません。付けるには、ほかのどれかを外してから選んでください。
        </Text>
      )}
      {adding && (
        <CategorySheet
          projectId={projectId}
          siblings={own}
          submitLabel={full ? "作る" : "作って付ける"}
          onSaved={(category) => {
            const all = [...categories, category];
            // A pick of another project may already stand for it by name.
            const { ids } = categoriesInProject(picked, all, projectId);
            if (!full && !ids.includes(category.id))
              onPick(togglePickedCategory(picked, category.id, all, projectId));
            setAdding(false);
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    label: {
      color: colors.foreground,
      fontSize: 13,
      fontWeight: "700",
      marginBottom: 7,
    },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
    option: {
      maxWidth: "100%",
      minHeight: 40,
      justifyContent: "center",
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      borderRadius: 20,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    off: { opacity: 0.45 },
    text: { color: colors.foreground, fontSize: 13 },
    chosen: { fontWeight: "700" },
    add: { borderStyle: "dashed", borderColor: colors.input },
    addText: { color: colors.primary, fontSize: 13, fontWeight: "700" },
    note: {
      color: colors.mutedForeground,
      fontSize: 12,
      lineHeight: 19,
      marginTop: 10,
    },
  });
