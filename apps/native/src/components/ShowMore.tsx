import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { COLLAPSED_LIMIT, isExpanded, remainingCount } from "../lib/view-limit";

// ビュー内の表示件数を切り替える。ビュー自体はスクロールさせず、ページ全体のスクロールを妨げない。
export function ShowMore({
  total,
  limit,
  label,
  onMore,
  onCollapse,
}: {
  total: number;
  limit: number;
  label?: string;
  onMore: () => void;
  onCollapse: () => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  const remaining = remainingCount(total, limit);
  // 隠れているタスクが無いときは、展開済みでも「閉じる」を出さない。
  const expanded = isExpanded(limit) && total > COLLAPSED_LIMIT;
  if (!remaining && !expanded) return null;
  return (
    <View style={styles.row}>
      {remaining > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label ?? ""}さらに表示、残り${remaining}件`}
          onPress={onMore}
          style={styles.button}
        >
          <Text style={styles.text}>さらに表示（残り{remaining}件）</Text>
        </Pressable>
      )}
      {expanded && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label ?? ""}表示を閉じる`}
          onPress={onCollapse}
          style={styles.button}
        >
          <Text style={styles.text}>閉じる</Text>
        </Pressable>
      )}
    </View>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    row: {
      flexDirection: "row",
      justifyContent: "center",
      gap: 18,
    },
    button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
    text: { color: colors.primary, fontSize: 12, fontWeight: "700" },
  });
