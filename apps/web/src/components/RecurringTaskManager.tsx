import { useInfiniteQuery } from "@tanstack/react-query";
import {
  categoriesInProject,
  PRIORITY_LABELS,
  type Priority,
  type RecurringTask,
  recurrenceDates,
  recurrenceLabel,
  recurringTaskEditSchema,
  type Snapshot,
} from "@taskroom/shared";
import { ChevronLeft } from "lucide-react";
import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useOperation } from "../lib/workspace";
import type { CategoryFormState } from "./CategoryForm";
import { ConfirmAction } from "./ConfirmAction";
import { Button, Field, Modal, ProjectBadge } from "./common";
import TaskCategoryField from "./TaskCategoryField";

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
  const [editing, setEditing] = useState<RecurringTask | null>(null);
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
                              setNotice(null);
                              setEditing(task);
                            }}
                          >
                            編集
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
      {editing && (
        <RecurringTaskEditor
          key={`${editing.id}:${editing.version}`}
          task={editing}
          snapshot={snapshot}
          disabled={disabled}
          onRefresh={onRefresh}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setNotice(
              "定期タスクを更新しました。これから追加するタスクに反映します。",
            );
            await Promise.all([listing.refetch(), onRefresh()]);
          }}
        />
      )}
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

// Edits what the schedule adds from now on. Tasks already added keep their content.
function RecurringTaskEditor({
  task,
  snapshot,
  disabled,
  onRefresh,
  onClose,
  onSaved,
}: {
  task: RecurringTask;
  snapshot: Snapshot;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const [title, setTitle] = useState(task.template.title);
  const [description, setDescription] = useState(task.template.description);
  const [priority, setPriority] = useState<Priority>(task.template.priority);
  const [assigneeId, setAssigneeId] = useState(task.template.assigneeId ?? "");
  const [advanceDays, setAdvanceDays] = useState(String(task.rule.advanceDays));
  const [categoryIds, setCategoryIds] = useState(
    task.template.categoryIds ?? [],
  );
  const [categoryForm, setCategoryForm] = useState<CategoryFormState>("empty");
  const [saving, setBusy] = useState(false);
  const busy = saving || categoryForm === "saving";
  const [error, setError] = useState<string | null>(null);
  const [discard, setDiscard] = useState(false);
  const operation = useOperation();
  const changed =
    title !== task.template.title ||
    description !== task.template.description ||
    priority !== task.template.priority ||
    assigneeId !== (task.template.assigneeId ?? "") ||
    advanceDays !== String(task.rule.advanceDays) ||
    categoryForm !== "empty" ||
    [...categoryIds].sort().join() !==
      [...(task.template.categoryIds ?? [])].sort().join();
  // Like the memo and new-task forms, closing with changes asks first.
  function close() {
    if (busy) return;
    if (changed) setDiscard(true);
    else onClose();
  }
  const people = snapshot.people.filter(
    (person) => person.projectId === task.projectId,
  );
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || busy) return;
    if (categoryForm === "typed") {
      setError(
        "作りかけのカテゴリがあります。カテゴリを作るか、「やめる」を押してから保存してください",
      );
      return;
    }
    const parsed = recurringTaskEditSchema.safeParse({
      title,
      description,
      priority,
      assigneeId: assigneeId || null,
      advanceDays: /^\d+$/.test(advanceDays.trim())
        ? Number(advanceDays.trim())
        : Number.NaN,
      // Without a list of categories (an old cache) the saved ones stay.
      categoryIds: snapshot.categories
        ? categoriesInProject(categoryIds, snapshot.categories, task.projectId)
            .ids
        : undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    const input = { ...parsed.data, id: task.id, version: task.version };
    setBusy(true);
    setError(null);
    let saved = false;
    try {
      await api.recurringTasks.update({
        ...input,
        operationId: operation(input),
      });
      saved = true;
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
    // The update is stored; a failed list reload afterwards is not a save
    // error and must not leave the editor open on an outdated version.
    if (saved) await onSaved().catch(() => undefined);
  }
  return (
    <>
      <Modal title="定期タスクを編集" onClose={close}>
        <form className="modal-body stack-form" onSubmit={save}>
          <p className="form-hint">
            これから追加するタスクに反映します。追加済みのタスクは変わりません。期限と繰り返しの間隔を変えるときは、設定を削除して作り直してください（
            {recurrenceLabel(task.rule)}）。
          </p>
          <Field label="タイトル">
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={200}
              required
              disabled={disabled || busy}
            />
          </Field>
          <Field label="説明">
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={5}
              maxLength={10000}
              disabled={disabled || busy}
            />
          </Field>
          <Field label="優先度">
            <select
              value={priority}
              onChange={(event) => setPriority(event.target.value as Priority)}
              disabled={disabled || busy}
            >
              {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="担当者">
            <select
              value={assigneeId}
              onChange={(event) => setAssigneeId(event.target.value)}
              disabled={disabled || busy}
            >
              <option value="">未割り当て</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </Field>
          <TaskCategoryField
            snapshot={snapshot}
            projectId={task.projectId}
            picked={categoryIds}
            onPick={setCategoryIds}
            disabled={disabled || busy}
            onRefresh={onRefresh}
            onFormState={setCategoryForm}
          />
          <Field label="期限の何日前に追加するか">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={365}
              value={advanceDays}
              onChange={(event) => setAdvanceDays(event.target.value)}
              required
              disabled={disabled || busy}
            />
          </Field>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="form-actions">
            <Button variant="outline" disabled={busy} onClick={close}>
              キャンセル
            </Button>
            <Button type="submit" disabled={disabled || busy}>
              {busy ? "保存中…" : "保存する"}
            </Button>
          </div>
        </form>
      </Modal>
      {discard && (
        <Modal title="未保存の変更" onClose={() => setDiscard(false)}>
          <div className="modal-body stack-form">
            <p>変更を保存せずに閉じますか？</p>
            <div className="form-actions">
              <Button variant="outline" onClick={() => setDiscard(false)}>
                編集を続ける
              </Button>
              <Button onClick={onClose}>保存せずに閉じる</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
