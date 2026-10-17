import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

export function CompletionNotificationSetting({
  target,
  disabled = false,
}: {
  target: { projectId: string } | { taskId: string };
  disabled?: boolean;
}) {
  const { styles, colors } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const [setting, setSetting] = useState<{
    enabled: boolean;
    inherited: boolean;
    version: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);
  const pending = useRef<PendingOperation | null>(null);
  const reloadAfterSave = useRef<(() => Promise<void>) | null>(null);
  const mutationError = useRef<string | null>(null);
  const projectId = "projectId" in target ? target.projectId : undefined;
  const taskId = "taskId" in target ? target.taskId : undefined;
  const load = useCallback(async () => {
    if (!workspace.editable) return;
    const current = ++generation.current;
    setLoading(true);
    try {
      const next = taskId
        ? await api.notifications.completionTask({ taskId })
        : await api.notifications.completionProject({
            projectId: projectId ?? "",
          });
      if (generation.current === current) {
        setSetting(next);
        setError(mutationError.current);
      }
    } catch (cause) {
      if (generation.current === current)
        setError(mutationError.current ?? errorMessage(cause));
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [projectId, taskId, workspace.editable]);
  const serverTime = workspace.data?.serverTime;
  useEffect(() => {
    if (!serverTime) return;
    if (lock.current) reloadAfterSave.current = load;
    else void load();
    return () => {
      generation.current++;
    };
  }, [load, serverTime]);
  async function change() {
    if (!workspace.editable || disabled || loading || lock.current || !setting)
      return;
    lock.current = true;
    setLoading(true);
    mutationError.current = null;
    setError(null);
    const current = generation.current;
    const fields = {
      ...target,
      enabled: !setting.enabled,
      version: setting.version,
    };
    setPendingEnabled(fields.enabled);
    pending.current = operationFor(pending.current, fields, Crypto.randomUUID);
    try {
      const operationId = pending.current.id;
      const next =
        "taskId" in fields
          ? await api.notifications.saveCompletionTask({
              ...fields,
              operationId,
            })
          : await api.notifications.saveCompletionProject({
              ...fields,
              operationId,
            });
      pending.current = null;
      if (generation.current !== current) return;
      setSetting({ ...next, inherited: false });
      await workspace.refresh(true);
    } catch (cause) {
      if (generation.current === current) {
        await load();
        const refreshed = await workspace.refresh(true);
        if (mounted.current) {
          mutationError.current = refreshed
            ? errorMessage(cause)
            : `${errorMessage(cause)} 最新の表示を読み込めませんでした。通知設定を再読み込みしてください。`;
          setError(mutationError.current);
        }
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setPendingEnabled(null);
        setLoading(false);
        const reload = reloadAfterSave.current;
        reloadAfterSave.current = null;
        if (reload) void reload();
      }
    }
  }
  return (
    <View style={styles.box}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel="タスクの完了を通知する"
        accessibilityState={{
          checked: pendingEnabled ?? setting?.enabled ?? false,
          disabled: !workspace.editable || disabled || loading || !setting,
        }}
        disabled={!workspace.editable || disabled || loading || !setting}
        onPress={() => void change()}
        style={styles.row}
      >
        <Text style={styles.label}>
          {(pendingEnabled ?? setting?.enabled) ? "☑" : "☐"}{" "}
          タスクの完了を通知する
        </Text>
        {loading && <ActivityIndicator color={colors.primary} />}
      </Pressable>
      <Text style={styles.note}>
        自分用の設定です。他のメンバーが完了したときに通知します。
        {taskId
          ? setting?.inherited
            ? "プロジェクトの通知設定に連動しています。"
            : "このタスクの通知を個別に設定しています。"
          : "個別に変更していない既存タスクと、新しいタスクに反映します。"}
      </Text>
      {error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {error && (
        <Pressable
          accessibilityRole="button"
          disabled={loading || !workspace.editable}
          onPress={() => {
            mutationError.current = null;
            void load();
          }}
        >
          <Text style={styles.link}>通知設定を再読み込み</Text>
        </Pressable>
      )}
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    box: {
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      gap: 8,
    },
    row: { flexDirection: "row", alignItems: "center", gap: 10 },
    label: {
      color: colors.foreground,
      fontWeight: "700",
      fontSize: 15,
      flex: 1,
    },
    note: { color: colors.mutedForeground, fontSize: 12, lineHeight: 19 },
    error: { color: colors.destructive },
    link: { color: colors.primary, fontWeight: "700" },
  });
