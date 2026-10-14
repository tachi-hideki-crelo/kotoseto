import type { NativeRelease } from "@taskroom/api/native-release";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  appUpdateErrorMessage,
  checkAppUpdate,
  installAppUpdate,
} from "../lib/app-updates";
import { type AppColors, useThemedStyles } from "../lib/theme";

export function AppUpdateNotice() {
  const { colors, styles } = useThemedStyles(createStyles);
  const [release, setRelease] = useState<NativeRelease | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const busyRef = useRef(false);
  const check = useCallback(async () => {
    if (Platform.OS !== "android" || running.current || busyRef.current) return;
    running.current = true;
    setChecking(true);
    try {
      const next = await checkAppUpdate();
      setRelease(next?.release ?? null);
      setError(null);
    } catch (cause) {
      setError(appUpdateErrorMessage(cause));
    } finally {
      running.current = false;
      setChecking(false);
    }
  }, []);
  useEffect(() => {
    void check();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void check();
    }, 15 * 60_000);
    return () => {
      listener.remove();
      clearInterval(timer);
    };
  }, [check]);
  async function update() {
    if (!release || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await installAppUpdate(release);
      if (result === "permission_required")
        Alert.alert(
          "アプリの更新",
          "コトセトからのインストールを許可した後、戻ってもう一度「更新する」を押してください。",
        );
    } catch (cause) {
      setError(appUpdateErrorMessage(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  if (Platform.OS !== "android" || (!release && !error)) return null;
  return (
    <SafeAreaView edges={["top"]} style={styles.safe}>
      <View style={styles.notice}>
        <View style={styles.text}>
          <Text style={styles.title}>
            {release
              ? `新しいコトセト ${release.version} が利用できます`
              : "更新情報を取得できませんでした"}
          </Text>
          {release && (
            <Text style={styles.note} numberOfLines={2}>
              {release.notes}
            </Text>
          )}
          {error && <Text style={styles.error}>{error}</Text>}
          {busy && (
            <Text style={styles.note}>
              更新ファイルをダウンロードしています…
            </Text>
          )}
          {checking && (
            <Text style={styles.note} accessibilityLiveRegion="polite">
              更新情報を確認しています…
            </Text>
          )}
        </View>
        {busy || checking ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() => void (release ? update() : check())}
          >
            <Text style={styles.buttonText}>
              {release ? "更新する" : "再試行"}
            </Text>
          </Pressable>
        )}
      </View>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    safe: { backgroundColor: colors.secondary },
    notice: {
      flexDirection: "row",
      alignItems: "center",
      padding: 14,
      gap: 12,
    },
    text: { flex: 1, gap: 4 },
    title: { color: colors.foreground, fontWeight: "700", fontSize: 14 },
    note: { color: colors.mutedForeground, fontSize: 12 },
    error: { color: colors.destructive, fontSize: 12 },
    button: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    buttonText: { color: colors.primaryForeground, fontWeight: "700" },
  });
