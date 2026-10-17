import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { api, errorMessage } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";
export function InvitationNotice({
  userId,
  serverTime,
  enabled,
}: {
  userId: string;
  serverTime: string;
  enabled: boolean;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [count, setCount] = useState(0),
    [error, setError] = useState<string | null>(null),
    [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: account identity, workspace refreshes, and manual retries recheck received invitations.
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void api.invitations
      .received({})
      .then((result) => {
        if (current) {
          setCount(result.invitations.length);
          setError(null);
        }
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [userId, serverTime, enabled, retry]);
  if (!enabled) return null;
  if (error)
    return (
      <Pressable
        accessibilityRole="button"
        style={styles.button}
        onPress={() => setRetry((value) => value + 1)}
      >
        <Text style={styles.error}>
          プロジェクト招待を確認できませんでした。タップして再試行
        </Text>
      </Pressable>
    );
  return count ? (
    <Pressable
      accessibilityRole="button"
      style={styles.button}
      onPress={() => router.push("/friends")}
    >
      <Text style={styles.text}>プロジェクトの招待が{count}件届いています</Text>
    </Pressable>
  ) : null;
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    button: {
      padding: 14,
      marginHorizontal: 16,
      marginVertical: 8,
      borderRadius: 14,
      backgroundColor: colors.secondary,
      minHeight: 48,
    },
    text: { color: colors.primary, fontSize: 14 },
    error: { color: colors.destructive, fontSize: 13 },
  });
