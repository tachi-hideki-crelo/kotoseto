import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MenuIcon, SettingsHeader } from "../components/SettingsMenu";
import { errorMessage } from "../lib/api";
import { ipadContentWidth, onIpad } from "../lib/ipad-layout";
import {
  openNotificationSettings,
  pushPermissionGranted,
  requestPushPermission,
} from "../lib/notification-settings";
import { disablePush, enablePush, isPushEnabled } from "../lib/push";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

export default function PushSettingsRoute() {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const locked = useRef(false),
    mounted = useRef(true);
  // Set while the phone's settings are open to allow notifications; turning
  // on finishes when the user comes back with them allowed.
  const enableOnReturn = useRef(false);
  const currentUser = useRef(workspace.userId);
  currentUser.current = workspace.userId;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: readAttempt restarts a failed device preference read when the user retries.
  useEffect(() => {
    const userId = workspace.userId;
    let current = true;
    setLoaded(false);
    setEnabled(false);
    setBusy(false);
    setError(null);
    if (userId)
      void isPushEnabled(userId)
        .then((value) => {
          if (current) {
            setEnabled(value);
            setLoaded(true);
          }
        })
        .catch((cause) => {
          if (current) setError(errorMessage(cause));
        });
    return () => {
      current = false;
    };
  }, [workspace.userId, readAttempt]);
  // The listener outlives renders; read the latest change() (and with it the
  // current editable state) instead of the one from when it was attached.
  const changeRef = useRef(change);
  changeRef.current = change;
  useEffect(() => {
    const check = () =>
      void pushPermissionGranted()
        .then((granted) => {
          if (!mounted.current) return;
          setAllowed(granted);
          // Wait for a running change to finish; the next return retries.
          if (enableOnReturn.current && !locked.current) {
            enableOnReturn.current = false;
            if (granted) void changeRef.current(true);
          }
        })
        .catch(() => undefined);
    check();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => listener.remove();
  }, []);
  // Turning off also opens the phone's notification settings, where the switch
  // the system actually uses lives. Turning on asks with the system dialog
  // while it still can, and opens the settings only when it cannot.
  async function toggle() {
    if (!loaded) return;
    // A new choice replaces any turn-on still waiting for the settings screen.
    enableOnReturn.current = false;
    if (enabled) await change(false, true);
    else await change(true);
  }
  async function change(on: boolean, openSettings = false) {
    const userId = workspace.userId;
    if (!workspace.editable || !userId || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!on) {
        await disablePush();
        // Push is already off here; a settings screen that will not open must
        // not read as a failed switch.
        if (openSettings) await openNotificationSettings().catch(() => {});
      } else if (await requestPushPermission()) {
        await enablePush(userId);
      } else {
        // Only a settings screen that actually opened may finish the change later.
        enableOnReturn.current = true;
        try {
          await openNotificationSettings();
        } catch (cause) {
          enableOnReturn.current = false;
          throw cause;
        }
      }
      const value = await isPushEnabled(userId);
      if (mounted.current && currentUser.current === userId) setEnabled(value);
    } catch (cause) {
      try {
        const value = await isPushEnabled(userId);
        if (mounted.current && currentUser.current === userId)
          setEnabled(value);
      } catch {
        if (mounted.current && currentUser.current === userId) setLoaded(false);
      }
      if (mounted.current && currentUser.current === userId)
        setError(errorMessage(cause));
    } finally {
      locked.current = false;
      if (mounted.current && currentUser.current === userId) setBusy(false);
    }
  }
  const disabled = !loaded || busy || !workspace.editable;
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="プッシュ通知" fallback="/settings" />
      <ScrollView
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
      >
        <View style={styles.intro}>
          <MenuIcon kind="notifications" color={colors.primary} />
          <Text style={styles.heading}>
            {onIpad() ? "この端末" : "このスマホ"}へのお知らせ
          </Text>
        </View>
        <Text style={styles.hint}>
          担当タスク、メンション、期限のお知らせを受け取ります。タスク完了のお知らせは、各プロジェクト・タスクの通知設定に従います。
        </Text>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="プッシュ通知"
          accessibilityState={{ checked: enabled, disabled, busy }}
          disabled={disabled}
          onPress={() => void toggle()}
          style={[styles.control, disabled && styles.disabled]}
        >
          <Text style={styles.title}>
            {loaded ? (enabled ? "オン" : "オフ") : "読み込み中…"}
          </Text>
          {busy ? (
            <ActivityIndicator color={colors.primary} />
          ) : (
            <View style={[styles.track, enabled && styles.active]}>
              <View style={[styles.thumb, enabled && styles.thumbOn]} />
            </View>
          )}
        </Pressable>
        <Text style={styles.hint}>
          この端末の設定です。オフにしたときと、オンにするのに通知の許可が必要なときは、
          {onIpad() ? "端末" : "スマホ"}
          の設定画面を開きます。そこでコトセトの通知を切り替えてください。
        </Text>
        {allowed !== null && (
          <Text style={styles.hint}>
            {onIpad() ? "端末" : "スマホ"}の通知の許可：
            {allowed ? "許可しています" : "許可していません"}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            void openNotificationSettings().catch((cause) =>
              setError(errorMessage(cause)),
            )
          }
          style={styles.control}
        >
          <Text style={styles.title}>
            {onIpad() ? "端末" : "スマホ"}の通知設定を開く
          </Text>
        </Pressable>
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {!loaded && error && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setReadAttempt((value) => value + 1)}
            style={styles.control}
          >
            <Text style={styles.title}>再読み込み</Text>
          </Pressable>
        )}
        {!workspace.online && (
          <Text style={styles.hint}>
            インターネットに接続すると変更できます。
          </Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    content: { padding: 20, gap: 18 },
    intro: { flexDirection: "row", alignItems: "center", gap: 12 },
    heading: { color: colors.foreground, fontSize: 18, fontWeight: "700" },
    hint: { color: colors.mutedForeground, fontSize: 13, lineHeight: 21 },
    title: { color: colors.foreground, fontSize: 16, fontWeight: "600" },
    control: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 18,
      minHeight: 70,
    },
    track: {
      width: 46,
      height: 28,
      borderRadius: 14,
      backgroundColor: colors.muted,
      justifyContent: "center",
      padding: 3,
    },
    active: { backgroundColor: colors.primary },
    thumb: {
      width: 22,
      height: 22,
      borderRadius: 11,
      backgroundColor: colors.foreground,
    },
    thumbOn: {
      alignSelf: "flex-end",
      backgroundColor: colors.primaryForeground,
    },
    error: { color: colors.destructive, fontSize: 13, lineHeight: 21 },
    disabled: { opacity: 0.5 },
  });
