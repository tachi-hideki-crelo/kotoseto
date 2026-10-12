import { useQuery } from "@tanstack/react-query";
import type { Snapshot } from "@taskroom/shared";
import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import { Button } from "./common";

export function CompletionNotificationSetting({
  snapshot,
  target,
  disabled,
  onSaved,
}: {
  snapshot: Snapshot;
  target: { projectId: string } | { taskId: string };
  disabled: boolean;
  onSaved: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const operation = useOperation();
  const task = "taskId" in target;
  const setting = useQuery({
    queryKey: ["completion-preference", snapshot.user.id, target],
    queryFn: () =>
      task
        ? api.notifications.completionTask(target)
        : api.notifications.completionProject(target),
    enabled: !disabled,
    retry: false,
    staleTime: 0,
  });
  async function change(enabled: boolean) {
    if (disabled || lock.current || !setting.data) return;
    lock.current = true;
    setPendingEnabled(enabled);
    setBusy(true);
    setError("");
    const fields = { ...target, enabled, version: setting.data.version };
    const operationId = operation(fields);
    try {
      if ("taskId" in fields)
        await api.notifications.saveCompletionTask({ ...fields, operationId });
      else
        await api.notifications.saveCompletionProject({
          ...fields,
          operationId,
        });
      await setting.refetch();
      await onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
      // A lost response or another-device change may already have applied it.
      try {
        await setting.refetch();
        await onSaved();
      } catch {
        setError(
          `${errorMessage(cause)} 最新の表示を読み込めませんでした。通知設定を再読み込みしてください。`,
        );
      }
    } finally {
      lock.current = false;
      setPendingEnabled(null);
      setBusy(false);
    }
  }
  return (
    <section className="completion-notification-setting">
      <label className="completion-notification-label">
        <input
          type="checkbox"
          checked={pendingEnabled ?? setting.data?.enabled ?? false}
          disabled={disabled || busy || setting.isFetching || !setting.data}
          onChange={(event) => void change(event.target.checked)}
        />
        <strong>タスクの完了を通知する</strong>
      </label>
      <p className="form-hint">
        自分用の設定です。他のメンバーが完了したときに通知します。
        {task
          ? setting.data?.inherited
            ? "プロジェクトの通知設定に連動しています。"
            : "このタスクの通知を個別に設定しています。"
          : "個別に変更していない既存タスクと、新しいタスクに反映します。"}
      </p>
      {(error || setting.isError) && (
        <p className="form-error" role="alert">
          {error || errorMessage(setting.error)}
        </p>
      )}
      {setting.isError && (
        <Button
          variant="outline"
          onClick={() => void setting.refetch()}
          disabled={busy || disabled}
        >
          通知設定を再読み込み
        </Button>
      )}
    </section>
  );
}
