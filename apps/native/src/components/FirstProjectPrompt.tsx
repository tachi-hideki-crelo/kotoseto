import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type AppColors, useThemedStyles } from "../lib/theme";

// Shown on the home page in place of the empty summary and views while the
// person has no project yet (the same words as the web app).
export function FirstProjectPrompt() {
  const { styles } = useThemedStyles(createStyles);
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        最初のプロジェクトをつくりましょう
      </Text>
      <Text style={styles.text}>
        自分のタスクから始めて、あとからメンバーを招待できます。
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="プロジェクトを作成"
        onPress={() =>
          router.push({ pathname: "/project/[id]", params: { id: "new" } })
        }
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={styles.buttonText}>プロジェクトを作成</Text>
      </Pressable>
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    card: {
      alignItems: "center",
      gap: 10,
      marginTop: 12,
      paddingHorizontal: 20,
      paddingVertical: 28,
      borderRadius: 20,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    },
    title: {
      color: colors.foreground,
      fontSize: 18,
      fontWeight: "700",
      textAlign: "center",
    },
    text: {
      color: colors.mutedForeground,
      fontSize: 14,
      lineHeight: 21,
      textAlign: "center",
    },
    button: {
      marginTop: 6,
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: 20,
      borderRadius: 12,
      backgroundColor: colors.primary,
    },
    pressed: { opacity: 0.8 },
    buttonText: {
      color: colors.primaryForeground,
      fontSize: 15,
      fontWeight: "700",
    },
  });
