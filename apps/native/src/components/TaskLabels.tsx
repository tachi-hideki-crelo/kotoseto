import { categoriesOf, type Project, type Task } from "@taskroom/shared";
import { StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

/**
 * The project and the categories of a task, on one line: a single category
 * with its name, several as emojis only. What opens the task reads the names
 * out (openTaskLabel).
 */
export function TaskLabels({
  task,
  project,
  color,
}: {
  task: Pick<Task, "categoryIds">;
  project: Project | undefined;
  color: string;
}) {
  const { styles } = useThemedStyles(createStyles);
  const categories = categoriesOf(
    task.categoryIds,
    useWorkspace().data?.categories,
  );
  if (!project && !categories.length) return null;
  const [only] = categories;
  return (
    <View style={styles.labels}>
      {project && (
        <Text
          numberOfLines={1}
          style={[
            styles.label,
            styles.project,
            { borderColor: color, backgroundColor: `${color}24` },
          ]}
        >
          {project.emoji ? `${project.emoji} ` : ""}
          {project.name}
        </Text>
      )}
      {categories.length === 1 ? (
        <View
          style={[
            styles.category,
            { borderColor: only.color, backgroundColor: `${only.color}24` },
          ]}
        >
          <Text style={styles.emoji}>{only.emoji}</Text>
          <Text numberOfLines={1} style={styles.name}>
            {only.name}
          </Text>
        </View>
      ) : (
        categories.length > 1 && (
          <Text style={styles.emojis}>
            {categories.map(({ emoji }) => emoji).join(" ")}
          </Text>
        )
      )}
    </View>
  );
}
const createStyles = (colors: AppColors) => {
  const label = {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 3,
  };
  const text = {
    color: colors.foreground,
    fontSize: 11,
    fontWeight: "600" as const,
  };
  return StyleSheet.create({
    labels: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      marginBottom: 5,
    },
    label: { ...label, ...text },
    // Gives way first, down to its emoji; then the category's name.
    project: { flexShrink: 1000, minWidth: 40 },
    category: {
      ...label,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      flexShrink: 1,
    },
    emoji: { ...text, flexShrink: 0 },
    name: { ...text, flexShrink: 1 },
    emojis: { ...text, flexShrink: 0 },
  });
};
