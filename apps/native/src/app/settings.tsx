import { router } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsHeader, SettingsRow } from "../components/SettingsMenu";
import { StorageUsageRow } from "../components/StorageUsageRow";
import { installedAppVersion } from "../lib/app-updates";
import { useColumns } from "../lib/columns-context";
import { openContactForm } from "../lib/contact";
import { openHelpPage } from "../lib/help";
import { ipadContentWidth, onIpad } from "../lib/ipad-layout";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

export default function SettingsRoute() {
  const { styles } = useThemedStyles(createStyles);
  const { data, error, authInvalid } = useWorkspace();
  const { wide } = useColumns();
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void installedAppVersion()
      .then((value) => {
        if (current)
          setVersion(
            value.version +
              (value.versionCode ? "（ビルド " + value.versionCode + "）" : ""),
          );
      })
      .catch(() => {
        if (current) setVersion("取得できませんでした");
      });
    return () => {
      current = false;
    };
  }, []);
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="設定" />
      <ScrollView
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
      >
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
            <StorageUsageRow />
            <SettingsRow
              icon="profile"
              title="退会"
              description="アカウントとデータを削除します"
              onPress={() => router.push("/account-deletion")}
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
              icon="friends"
              title="ブロック中のユーザー"
              description="ブロックした人の確認と解除"
              onPress={() => router.push("/blocked-users")}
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
            {wide && (
              <SettingsRow
                icon="columns"
                title="広い画面のカラム数"
                description="折りたたみを開いたときや横向きの初期の幅を選びます。ビューごとの設定が優先されます"
                onPress={() =>
                  router.push({
                    pathname: "/display-settings",
                    params: { section: "columns" },
                  })
                }
              />
            )}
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
              description={`${onIpad() ? "この端末" : "このスマホ"}へのお知らせをオン・オフにします`}
              onPress={() => router.push("/push-settings")}
            />
            <Text accessibilityRole="header" style={styles.heading}>
              ヘルプ
            </Text>
            <SettingsRow
              icon="help"
              title="使い方ガイド"
              description="機能の使い方とよくある質問"
              onPress={openHelpPage}
            />
            <SettingsRow
              icon="help"
              title="はじめの説明をもう一度見る"
              description="最初に出る説明を、もう一度表示します"
              onPress={() =>
                router.push({ pathname: "/welcome", params: { replay: "1" } })
              }
            />
            <Text accessibilityRole="header" style={styles.heading}>
              外部サービスとの連携
            </Text>
            <SettingsRow
              icon="calendar"
              title="Googleカレンダー連携"
              description="期限付きタスクをGoogleカレンダーへ自動反映します"
              onPress={() => router.push("/google-calendar")}
            />
          </>
        )}
        <Text style={styles.heading}>アプリについて</Text>
        <SettingsRow
          icon="summary"
          title="お問い合わせ"
          description="不具合の報告やご要望をフォームで送ります"
          onPress={() => void openContactForm()}
        />
        <Text accessibilityLabel="現在のバージョン" style={styles.hint}>
          バージョン {version ?? "確認中…"}
        </Text>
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
