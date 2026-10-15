import { router } from "expo-router";
import { ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsHeader, SettingsRow } from "../components/SettingsMenu";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

export default function SettingsRoute() {
  const { styles } = useThemedStyles(createStyles);
  const { data, error, authInvalid } = useWorkspace();
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="設定" />
      <ScrollView contentContainerStyle={styles.content}>
        {!data ? (
          <Text style={styles.hint}>
            {authInvalid
              ? "ログインし直してください。"
              : (error ?? "設定を読み込んでいます。")}
          </Text>
        ) : (
          <>
            <Text accessibilityRole="header" style={styles.heading}>
              アカウント
            </Text>
            <SettingsRow
              icon="profile"
              title="プロフィール"
              description="名前・アイコンの変更とログアウト"
              onPress={() => router.navigate("/profile")}
            />
            <Text accessibilityRole="header" style={styles.heading}>
              表示とタスク
            </Text>
            <SettingsRow
              icon="friends"
              title="ともだちリスト"
              description="ともだちの管理と、届いたプロジェクト招待の確認"
              onPress={() => router.push("/friends")}
            />
            <SettingsRow
              icon="theme"
              title="表示テーマ"
              description="ライト・ダーク・端末に合わせた表示を選びます"
              onPress={() =>
                router.push({
                  pathname: "/display-settings",
                  params: { section: "theme" },
                })
              }
            />
            <SettingsRow
              icon="completed"
              title="完了したタスクの表示"
              description="完了したタスクを非表示にするタイミングを選びます"
              onPress={() =>
                router.push({
                  pathname: "/display-settings",
                  params: { section: "completed" },
                })
              }
            />
            <SettingsRow
              icon="summary"
              title="タスクの概要カード"
              description="表示するカードと並び順を変更します"
              onPress={() =>
                router.push({
                  pathname: "/display-settings",
                  params: { section: "summary" },
                })
              }
            />
            <SettingsRow
              icon="recurring"
              title="定期タスクの管理"
              description="繰り返し設定の確認・停止・削除を行います"
              onPress={() => router.push("/recurring-tasks")}
            />
            <Text accessibilityRole="header" style={styles.heading}>
              通知
            </Text>
            <SettingsRow
              icon="notifications"
              title="プッシュ通知"
              description="このスマホへのお知らせをオン・オフにします"
              onPress={() => router.push("/push-settings")}
            />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    content: { paddingHorizontal: 20, paddingBottom: 30 },
    heading: {
      color: colors.mutedForeground,
      fontSize: 13,
      fontWeight: "700",
      marginTop: 20,
      marginBottom: 8,
    },
    hint: { color: colors.mutedForeground, fontSize: 14, lineHeight: 22 },
  });
