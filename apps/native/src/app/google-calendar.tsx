import {
  type CalendarSettings,
  GOOGLE_CALENDAR_SCOPES,
  type GoogleCalendarStatus,
  type Snapshot,
} from "@taskroom/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsHeader } from "../components/SettingsMenu";
import { api, errorMessage } from "../lib/api";
import { authClient } from "../lib/auth";
import { ipadContentWidth } from "../lib/ipad-layout";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
export default function GoogleCalendarRoute() {
  const workspace = useWorkspace(),
    { styles } = useThemedStyles(createStyles);
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="Googleカレンダー連携" fallback="/settings" />
      {workspace.data ? (
        <CalendarForm
          key={workspace.userId}
          snapshot={workspace.data}
          disabled={!workspace.editable}
        />
      ) : (
        <Text style={styles.hint}>
          {workspace.error ?? "ログイン状態を確認しています…"}
        </Text>
      )}
    </SafeAreaView>
  );
}
function CalendarForm({
  snapshot,
  disabled,
}: {
  snapshot: Snapshot;
  disabled: boolean;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [status, setStatus] = useState<GoogleCalendarStatus | null>(null),
    [form, setForm] = useState<CalendarSettings | null>(null),
    [error, setError] = useState<string | null>(null),
    [readError, setReadError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [resetReady, setResetReady] = useState(false);
  const mounted = useRef(true),
    lock = useRef(false);
  const projectsRef = useRef(snapshot.projects);
  projectsRef.current = snapshot.projects;
  const reads = useRef(0);
  const load = useCallback(async (reset = false) => {
    if (reset) setError(null);
    const read = ++reads.current;
    try {
      const next = await api.googleCalendar.status({});
      if (!mounted.current || read !== reads.current) return;
      setStatus(next);
      setForm((current) =>
        reset || !current
          ? {
              enabled: next.enabled,
              taskScope: next.taskScope,
              projectIds: next.projectIds.filter((id) =>
                projectsRef.current.some((p) => p.id === id),
              ),
              version: next.version,
            }
          : current,
      );
      setReadError(null);
    } catch (cause) {
      if (mounted.current && read === reads.current)
        setReadError(errorMessage(cause));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load(true);
    const timer = setInterval(() => {
      if (!lock.current && AppState.currentState === "active") void load();
    }, 10000);
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active" && !lock.current) void load();
    });
    return () => {
      mounted.current = false;
      clearInterval(timer);
      listener.remove();
    };
  }, [load]);
  async function run(action: () => Promise<void>) {
    if (disabled || lock.current) return;
    lock.current = true;
    reads.current += 1;
    setBusy(true);
    setError(null);
    setReadError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const message = error ?? readError;
  if (!status || !form)
    return (
      <View style={styles.content}>
        {message ? (
          <>
            <Text accessibilityRole="alert" style={styles.error}>
              {message}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void load(true)}
            >
              <Text style={styles.link}>再読み込み</Text>
            </Pressable>
          </>
        ) : (
          <Text style={styles.hint}>連携設定を読み込んでいます…</Text>
        )}
      </View>
    );
  const locked = disabled || busy || !status.available;
  // An older server does not send planAllowed.
  const planBlocked = status.planAllowed === false;
  const enableBlocked =
    locked || (!form.enabled && (!status.authorized || planBlocked));
  const button = (label: string, action: () => void, blocked = locked) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={blocked}
      style={[styles.button, blocked && styles.disabled]}
      onPress={action}
    >
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
  return (
    <ScrollView contentContainerStyle={[styles.content, ipadContentWidth(720)]}>
      <Text style={styles.hint}>
        コトセト専用カレンダーに、選んだ期限付きタスクを予定として自動反映します。Google側での編集はコトセトには反映されません。
      </Text>
      {planBlocked && (
        <Text style={styles.text}>
          Googleカレンダー連携は、今のプランでは使えません
        </Text>
      )}
      {!status.available && (
        <Text accessibilityRole="alert" style={styles.error}>
          Googleカレンダー連携の接続設定が必要です。
        </Text>
      )}
      <Text style={styles.heading}>
        Googleアカウント：{status.authorized ? "連携済み" : "未連携"}
      </Text>
      {button(
        status.authorized
          ? "Googleアカウントを再連携"
          : "Googleアカウントを連携",
        () =>
          void run(async () => {
            const result = await authClient.linkSocial({
              provider: "google",
              scopes: [...GOOGLE_CALENDAR_SCOPES],
              callbackURL: "kotoseto://google-calendar",
              errorCallbackURL: "kotoseto://google-calendar",
              additionalParams: {
                access_type: "offline",
                prompt: "consent select_account",
              },
            });
            if (!mounted.current) return;
            if (result.error)
              throw new Error(
                "Googleアカウントとの連携を完了できませんでした。",
              );
            await load();
          }),
      )}
      <Text style={styles.hint}>
        Googleで専用カレンダーの作成・予定管理と、連携先確認のためのカレンダー一覧の読み取りを許可します。許可後、自動同期をONにして保存してください。
      </Text>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel="自動同期をONにする"
        accessibilityState={{
          checked: form.enabled,
          disabled: enableBlocked,
        }}
        disabled={enableBlocked}
        style={[styles.option, planBlocked && enableBlocked && styles.disabled]}
        onPress={() => setForm({ ...form, enabled: !form.enabled })}
      >
        <Text style={styles.text}>
          {form.enabled ? "☑" : "□"} 自動同期をONにする
        </Text>
      </Pressable>
      <Text style={styles.heading}>同期するタスク</Text>
      {(
        [
          ["assigned", "自分が担当するタスク"],
          ["projects", "選択したプロジェクトの全タスク"],
        ] as const
      ).map(([value, label]) => (
        <Pressable
          key={value}
          accessibilityRole="radio"
          accessibilityLabel={label}
          accessibilityState={{
            checked: form.taskScope === value,
            disabled: locked,
          }}
          disabled={locked}
          style={styles.option}
          onPress={() => setForm({ ...form, taskScope: value })}
        >
          <Text style={styles.text}>
            {form.taskScope === value ? "●" : "○"} {label}
          </Text>
        </Pressable>
      ))}
      {form.taskScope === "projects" && (
        <View>
          <Text style={styles.heading}>同期するプロジェクト</Text>
          {snapshot.projects.map((p) => (
            <Pressable
              key={p.id}
              accessibilityRole="checkbox"
              accessibilityLabel={p.name}
              accessibilityState={{
                checked: form.projectIds.includes(p.id),
                disabled: locked,
              }}
              disabled={locked}
              style={styles.option}
              onPress={() =>
                setForm({
                  ...form,
                  projectIds: form.projectIds.includes(p.id)
                    ? form.projectIds.filter((id) => id !== p.id)
                    : [...form.projectIds, p.id],
                })
              }
            >
              <Text style={styles.text}>
                {form.projectIds.includes(p.id) ? "☑" : "□"} {p.emoji ?? ""}{" "}
                {p.name}
              </Text>
            </Pressable>
          ))}
          {!snapshot.projects.length && (
            <Text style={styles.hint}>
              参加しているプロジェクトがありません。
            </Text>
          )}
        </View>
      )}
      <Text style={styles.hint}>
        日付だけの期限は終日、開始〜終了のあるタスクはその期間で登録します。日時だけの期限は30分前からの予定になります。通常は数分以内、初回や件数が多い場合は順次反映します。
      </Text>
      <Text style={styles.hint}>
        完了したタスクは「✓」付きで残します。タスクの削除、期限の解除、担当・対象の変更時は対応する予定を削除します。同期をOFFにしても登録済みの予定は残ります。
      </Text>
      {button(
        "設定を保存",
        () =>
          void run(async () => {
            const next = await api.googleCalendar.save(form);
            if (mounted.current) {
              setStatus(next);
              setForm({ ...form, version: next.version });
              setNotice("同期設定を保存しました。");
            }
          }),
        locked ||
          (form.enabled && (!status.authorized || planBlocked)) ||
          (form.enabled &&
            form.taskScope === "projects" &&
            !form.projectIds.length),
      )}
      {button(
        status.syncing ? "同期中…" : "今すぐ同期",
        () =>
          void run(async () => {
            await api.googleCalendar.sync({});
            if (mounted.current)
              setNotice("同期を受け付けました。順次反映します。");
            await load();
          }),
        locked || planBlocked || !status.enabled || status.syncing,
      )}
      {(status.creationUncertain || status.calendarMissing) &&
        !status.syncing && (
          <View>
            {resetReady ? (
              <>
                <Text style={styles.hint}>
                  既存の専用カレンダーが確認できないと、新しいカレンダーが追加される場合があります。作成をやり直しますか？
                </Text>
                {button(
                  "確認して作成をやり直す",
                  () =>
                    void run(async () => {
                      const next = await api.googleCalendar.restartCreation({
                        version: status.version,
                      });
                      if (mounted.current) {
                        setStatus(next);
                        setForm({ ...form, version: next.version });
                        setResetReady(false);
                      }
                    }),
                  locked || planBlocked,
                )}
                {button("キャンセル", () => setResetReady(false), busy)}
              </>
            ) : (
              button(
                "専用カレンダーの作成をやり直す",
                () => setResetReady(true),
                locked || planBlocked,
              )
            )}
          </View>
        )}
      {status.lastSyncAt && (
        <Text style={styles.hint}>
          最終同期：
          {new Date(status.lastSyncAt).toLocaleString("ja-JP", {
            timeZone: "Asia/Tokyo",
          })}
        </Text>
      )}
      {status.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {status.error}
        </Text>
      )}
      {message && (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {message}
          </Text>
          {button("再読み込み", () => void load(true), busy)}
        </>
      )}
      {notice && (
        <Text accessibilityRole="alert" style={styles.link}>
          {notice}
        </Text>
      )}
    </ScrollView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    content: { padding: 20, gap: 14, paddingBottom: 40 },
    heading: { color: colors.foreground, fontWeight: "700", fontSize: 16 },
    text: { color: colors.foreground, fontSize: 14, lineHeight: 22 },
    hint: { color: colors.mutedForeground, fontSize: 13, lineHeight: 21 },
    error: { color: colors.destructive, fontSize: 13, lineHeight: 21 },
    link: { color: colors.primary, fontSize: 14, fontWeight: "600" },
    button: {
      borderRadius: 14,
      padding: 16,
      backgroundColor: colors.secondary,
      minHeight: 48,
    },
    option: { paddingVertical: 12, minHeight: 44 },
    disabled: { opacity: 0.45 },
  });
