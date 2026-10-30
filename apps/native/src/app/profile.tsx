import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { BottomNavigation } from "../components/BottomNavigation";
import { ProfileSettings } from "../components/ProfileSettings";
import {
  MenuIcon,
  SettingsHeader,
  SettingsRow,
} from "../components/SettingsMenu";
import { errorMessage } from "../lib/api";
import { navigationHidden } from "../lib/keyboard-safe-area";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useKeyboardVisible } from "../lib/use-keyboard-visible";
import { useWorkspace } from "../lib/workspace";

export default function ProfileRoute() {
  const workspace = useWorkspace();
  const { data: snapshot } = workspace;
  const { project: requested } = useLocalSearchParams<{ project?: string }>();
  const { colors, styles } = useThemedStyles(createStyles);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const keyboardVisible = useKeyboardVisible();
  const logoutLock = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function logout() {
    if (logoutLock.current) return;
    logoutLock.current = true;
    setLogoutBusy(true);
    setLogoutError(null);
    try {
      await workspace.logout();
      if (mounted.current) router.replace("/");
    } catch (cause) {
      // The workspace clears personal data before sign-out. Keep this error
      // at route level so it survives the profile editor being unmounted.
      if (mounted.current) setLogoutError(errorMessage(cause));
      throw cause;
    } finally {
      logoutLock.current = false;
      if (mounted.current) setLogoutBusy(false);
    }
  }
  const projectId = snapshot?.projects.find(
    (project) => project.id === requested,
  )?.id;
  const unread =
    snapshot?.projects.reduce(
      (count, item) => count + (snapshot.chatStates?.[item.id]?.unread ?? 0),
      0,
    ) ?? 0;
  return (
    <SafeAreaView style={styles.page} edges={["top", "left", "right"]}>
      <View style={styles.header}>
        <View style={styles.title}>
          <SettingsHeader title="マイページ" />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="設定を開く"
          onPress={() => router.push("/settings")}
          style={styles.settings}
        >
          <MenuIcon kind="settings" color={colors.foreground} />
        </Pressable>
      </View>
      {!snapshot ? (
        <View style={styles.empty}>
          <Text
            accessibilityRole={logoutError ? "alert" : undefined}
            style={logoutError ? styles.error : styles.hint}
          >
            {logoutBusy
              ? "ログアウトしています…"
              : (logoutError ??
                (workspace.authInvalid
                  ? "ログインし直してください。"
                  : (workspace.error ?? "プロフィールを読み込んでいます。")))}
          </Text>
          {logoutError && (
            <Pressable
              accessibilityRole="button"
              disabled={logoutBusy}
              onPress={() => {
                void logout().catch(() => undefined);
              }}
              style={styles.retry}
            >
              <Text style={styles.link}>ログアウトを再試行</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={logoutBusy}
            onPress={() => router.replace("/")}
            style={styles.retry}
          >
            <Text style={styles.link}>ホームへ戻る</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <ProfileSettings
            key={snapshot.user.id}
            snapshot={snapshot}
            editable={workspace.editable}
            onRefresh={() => workspace.refresh(true)}
            onLogout={logout}
            links={
              <View style={styles.links}>
                <Text accessibilityRole="header" style={styles.heading}>
                  マイページのメニュー
                </Text>
                <SettingsRow
                  icon="widgets"
                  title="ウィジェット設定"
                  description="ホーム画面に置くウィジェットを設定します"
                  onPress={() => router.push("/widgets")}
                />
                <SettingsRow
                  icon="friends"
                  title="ともだちリスト"
                  description="ともだちの管理と、届いたプロジェクト招待の確認"
                  onPress={() => router.push("/friends")}
                />
                <SettingsRow
                  icon="history"
                  title="過去のタスク"
                  description="過去に完了したタスクを確認します"
                  onPress={() =>
                    router.push({
                      pathname: "/",
                      params: { mode: "history", project: projectId },
                    })
                  }
                />
              </View>
            }
          />
          {!navigationHidden(keyboardVisible) && (
            <BottomNavigation
              mode="profile"
              unread={unread}
              disabled={false}
              person={snapshot.user}
              canAdd={workspace.editable && snapshot.projects.length > 0}
              onSelect={(section) => {
                if (section !== "profile")
                  router.navigate({
                    pathname: "/",
                    params: {
                      mode: section,
                      project: section === "chat" ? undefined : projectId,
                      widget: undefined,
                      message: undefined,
                      month: undefined,
                    },
                  });
              }}
              onAdd={() => {
                const id = projectId ?? snapshot.projects[0]?.id;
                if (workspace.editable && id)
                  router.push({
                    pathname: "/task/[id]",
                    params: { id: "new", projectId: id },
                  });
              }}
            />
          )}
        </>
      )}
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    header: { flexDirection: "row", alignItems: "center", paddingRight: 16 },
    title: { flex: 1 },
    settings: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
    },
    empty: { padding: 20, gap: 16 },
    hint: {
      color: colors.mutedForeground,
      fontSize: 14,
      lineHeight: 22,
    },
    error: { color: colors.destructive, fontSize: 14, lineHeight: 22 },
    retry: {
      backgroundColor: colors.secondary,
      padding: 14,
      borderRadius: 12,
      minHeight: 48,
      alignItems: "center",
    },
    link: { color: colors.primary, fontSize: 14, fontWeight: "600" },
    links: {
      marginTop: 12,
      paddingTop: 16,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    heading: {
      color: colors.mutedForeground,
      fontSize: 13,
      fontWeight: "700",
      marginBottom: 8,
    },
  });
