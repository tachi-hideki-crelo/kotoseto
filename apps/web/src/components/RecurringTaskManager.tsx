import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type RecurringTask,
  recurrenceDates,
  recurrenceLabel,
  type Snapshot,
} from "@taskroom/shared";
import { ChevronLeft } from "lucide-react";
import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import { ConfirmAction } from "./ConfirmAction";
import { Button, Field, Modal, ProjectBadge } from "./common";

export default function RecurringTaskManager({
  snapshot,
  disabled,
  onClose,
  onBack,
  onRefresh,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  onClose: () => void;
  onBack: () => void;
  onRefresh: () => Promise<unknown>;
}) {
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<RecurringTask | null>(null);
  const pending = useRef(false);
  const operation = useOperation();
  const listing = useInfiniteQuery({
    queryKey: [
      "recurring-tasks",
      snapshot.user.id,
      snapshot.projects
        .map((p) => p.id)
        .sort()
        .join(","),
      projectId,
    ],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.recurringTasks.list(
        {
          ...(projectId ? { projectId } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: !disabled,
    retry: false,
    staleTime: 0,
    gcTime: 60000,
  });
  async function toggle(task: RecurringTask) {
    if (disabled || pending.current) return;
    pending.current = true;
    setBusy(task.id);
    setError(null);
    setNotice(null);
    const active = !(task.active && task.canRun);
    const input = { id: task.id, version: task.version, active };
    try {
      await api.recurringTasks.setActive({
        ...input,
        operationId: operation(input),
      });
      setNotice(active ? "自動追加を再開しました" : "自動追加を停止しました");
      await Promise.all([listing.refetch({ throwOnError: true }), onRefresh()]);
    } catch (cause) {
      setError(errorMessage(cause));
      void listing.refetch();
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }
  const tasks = Array.from(
    new Map(
      (listing.data?.pages.flatMap((page) => page.tasks) ?? []).map((task) => [
        task.id,
        task,
      ]),
    ).values(),
  );
  async function remove(task: RecurringTask) {
    if (disabled || pending.current) return;
    pending.current = true;
    setBusy(task.id);
    setError(null);
    const input = { kind: "delete", id: task.id, version: task.version };
    try {
      await api.recurringTasks.delete({
        id: task.id,
        version: task.version,
        operationId: operation(input),
      });
      setDeleting(null);
      setNotice("定期タスクの設定を削除しました。作成済みのタスクは残ります。");
      await Promise.all([listing.refetch({ throwOnError: true }), onRefresh()]);
    } catch (cause) {
      setError(errorMessage(cause));
      void listing.refetch();
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }
  return (
    <>
      <Modal title="定期タスクの管理" onClose={onClose} closeOnBackdrop>
        <div className="modal-body stack-form">
          <Button
            variant="ghost"
            className="settings-back"
            disabled={!!busy}
            onClick={onBack}
          >
            <ChevronLeft size={17} />
            設定に戻る
          </Button>
          <p className="form-hint">
            初回はすぐに作成し、2回目以降は期限の指定日数前に自動追加します。停止しても、作成済みのタスクは残ります。再開すると、期限が過ぎた回は飛ばして次の回から追加します。
          </p>
          <Field label="プロジェクト">
            <select
              value={projectId}
              disabled={!!busy}
              onChange={(event) => setProjectId(event.target.value)}
            >
              <option value="">すべてのプロジェクト</option>
              {snapshot.projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.emoji} {project.name}
                </option>
              ))}
            </select>
          </Field>
          {notice && (
            <p role="status" className="form-success">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          {disabled ? (
            <p className="form-hint">オンラインで設定を確認・変更できます。</p>
          ) : (
            <>
              {listing.isPending && <p role="status">読み込み中…</p>}
              {listing.isError && (
                <div role="alert" className="form-error">
                  {errorMessage(listing.error)}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void listing.refetch()}
                    disabled={listing.isFetching}
                  >
                    再読み込み
                  </Button>
                </div>
              )}
              {!listing.isPending && !listing.isError && !tasks.length && (
                <p className="form-hint">
                  定期タスクはまだありません。タスク追加時に「定期タスクにする」を選択してください。
                </p>
              )}
              <div className="recurring-list">
                {!listing.isError &&
                  tasks.map((task) => {
                    const next = recurrenceDates(
                      task.template,
                      task.rule,
                      task.nextOccurrence,
                    );
                    return (
                      <article className="recurring-item" key={task.id}>
                        <ProjectBadge
                          project={snapshot.projects.find(
                            (p) => p.id === task.projectId,
                          )}
                        />
                        <div className="recurring-heading">
                          <h3>{task.template.title}</h3>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!!busy || listing.isFetching}
                            onClick={() => void toggle(task)}
                          >
                            {busy === task.id
                              ? "保存中…"
                              : task.active && task.canRun
                                ? "停止する"
                                : "再開する"}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!!busy || listing.isFetching}
                            onClick={() => {
                              setError(null);
                              setDeleting(task);
                            }}
                          >
                            設定を削除
                          </Button>
                        </div>
                        <p>
                          {recurrenceLabel(task.rule)} · 期限の
                          {task.rule.advanceDays}日前に追加
                        </p>
                        <p>
                          {task.active && task.canRun ? "自動追加中" : "停止中"}
                          {task.active && !task.canRun
                            ? "（作成者がプロジェクトから離れたため）"
                            : ""}
                        </p>
                        {task.active && task.canRun && next && (
                          <p>
                            次回の期限：{next.deadlineDay} ／ 追加日：
                            {task.nextAddDate}
                          </p>
                        )}
                      </article>
                    );
                  })}
              </div>
              {listing.hasNextPage && (
                <Button
                  variant="outline"
                  disabled={listing.isFetching || !!busy}
                  onClick={() => void listing.fetchNextPage()}
                >
                  {listing.isFetchingNextPage ? "読み込み中…" : "さらに表示"}
                </Button>
              )}
            </>
          )}
        </div>
      </Modal>
      {deleting && (
        <ConfirmAction
          title="定期タスクの設定を削除"
          confirmText="設定を削除する"
          busy={!!busy}
          disabled={disabled}
          error={error}
          onClose={() => setDeleting(null)}
          onConfirm={() => void remove(deleting)}
        >
          <p>「{deleting.template.title}」の繰り返し設定を削除しますか？</p>
          <p className="form-hint">
            今後の自動追加を終了します。作成済みのタスクは残ります。設定の削除は取り消せません。
          </p>
        </ConfirmAction>
      )}
    </>
  );
}
