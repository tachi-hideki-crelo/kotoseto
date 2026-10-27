import { hasDescription, type Task } from "@taskroom/shared";
import { StyleSheet, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";

// 説明が入力されているタスクのタイトル横に付ける目印（3本線のアイコン）。
export function DescriptionMark({ task }: { task: Task }) {
  const { styles } = useThemedStyles(createStyles);
  if (!hasDescription(task)) return null;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="説明あり"
      style={styles.mark}
    >
      <View style={styles.line} />
      <View style={[styles.line, styles.short]} />
      <View style={styles.line} />
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    mark: { width: 12, gap: 2, marginLeft: 6, justifyContent: "center" },
    line: {
      height: 1.5,
      borderRadius: 1,
      backgroundColor: colors.mutedForeground,
    },
    short: { width: 8 },
  });
