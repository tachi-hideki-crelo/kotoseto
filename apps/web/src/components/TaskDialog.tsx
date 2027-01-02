import {
  type Attachment,
  categoriesInProject,
  type DraftPendingOperation,
  type Message,
  type Note,
  PRIORITY_LABELS,
  type RecurrenceRule,
  type Snapshot,
  STATUS_LABELS,
  type Status,
  saveDraftKeepingInput,
  type Task,
  type TaskDraft,
  taskCreationSchema,
  taskDraftFields,
  validDateOnly,
} from "@taskroom/shared";
import {
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  LoaderCircle,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { useSingleTapSubmit } from "../lib/use-single-tap-submit";
import { useOperation } from "../lib/workspace";
import {
  type CategoryFormState,
  UNFINISHED_CATEGORY_MESSAGE,
} from "./CategoryForm";
import { CompletionNotificationSetting } from "./CompletionNotificationSetting";
import {
  AttachmentList,
  Button,
  Field,
  Modal,
  type Uploaded,
  UploadField,
} from "./common";
import { DateField } from "./DateField";
import { RecurrenceFields } from "./RecurrenceFields";
import TaskCategoryField from "./TaskCategoryField";
import { TaskDraftPanel } from "./TaskDraftPanel";

function dateTimeInput(value: string | null | undefined) {
  return value
    ? new Date(new Date(value).getTime() + 9 * 3600000)
        .toISOString()
        .slice(0, 16)
    : "";
}
type TaskFormValues = {
  project: string;
  title: string;
  description: string;
  status: Status;
  priority: string;
  assignee: string;
  dueMode: string;
  date: string;
  time: string;
  startMode: string;
  startDate: string;
  startTime: string;
  recurrence: RecurrenceRule | null;
  completionNotificationOverride: boolean | undefined;
  categories: string[];
  files: string[];
};
// Equal for two forms that would save the same task.
function comparable(values: TaskFormValues) {
  return JSON.stringify({
    ...values,
    // The form keeps a date it no longer shows, for switching back to it.
    date: values.dueMode === "date" ? values.date : "",
    time: values.dueMode === "time" ? values.time : "",
    startDate: values.startMode === "date" ? values.startDate : "",
    startTime: values.startMode === "time" ? values.startTime : "",
    // The same repeat setting compares equal whatever its key order.
    recurrence: values.recurrence
      ? Object.fromEntries(
          Object.entries(values.recurrence).sort(([a], [b]) =>
            a < b ? -1 : 1,
          ),
        )
      : null,
    categories: [...values.categories].sort(),
  });
}
export default function TaskDialog({
  snapshot,
  task,
  source,
  note,
  sourceAttachments,
  projectId,
  initialStatus = "todo",
  initialDate,
  initialCategoryIds,
  onClose,
  onSaved,
  onSource,
  disabled,
  readError,
  onRetryRead,
  retryingRead = false,
}: {
  snapshot: Snapshot;
  task?: Task;
  source?: Message;
  note?: Note;
  sourceAttachments?: Attachment[];
  projectId?: string;
  initialStatus?: Status;
  initialDate?: string;
  initialCategoryIds?: string[];
  onClose: () => void;
  onSaved: (id?: string) => Promise<void>;
  onSource: (id: string) => void;
  disabled: boolean;
  readError?: string;
  onRetryRead?: () => void;
  retryingRead?: boolean;
}) {
  const [project, setProject] = useState(
    task?.projectId ??
      source?.projectId ??
      projectId ??
      snapshot.projects[0]?.id ??
      "",
  );
  const [title, setTitle] = useState(
    // A chat post becomes the description; the title is left for the user to write.
    task?.title ?? note?.title ?? "",
  );
  const [description, setDescription] = useState(
    task?.description ?? note?.body ?? source?.body ?? "",
  );
  const [status, setStatus] = useState(task?.status ?? initialStatus);
  const [priority, setPriority] = useState(task?.priority ?? "none");
  const [assignee, setAssignee] = useState(task?.assigneeId ?? "");
  const [dueMode, setDueMode] = useState(
    task?.dueAt ? "time" : task?.dueDate || initialDate ? "date" : "none",
  );
  const [date, setDate] = useState(task?.dueDate ?? initialDate ?? "");
  const [time, setTime] = useState(
    task?.dueAt
      ? new Date(new Date(task.dueAt).getTime() + 9 * 3600000)
          .toISOString()
          .slice(0, 16)
      : "",
  );
  const [startMode, setStartMode] = useState(
    task?.startAt ? "time" : task?.startDate ? "date" : "none",
  );
  const [startDate, setStartDate] = useState(task?.startDate ?? "");
  const [startTime, setStartTime] = useState(
    task?.startAt
      ? new Date(new Date(task.startAt).getTime() + 9 * 3600000)
          .toISOString()
          .slice(0, 16)
      : "",
  );
  const [version, setVersion] = useState(task?.version ?? 0);
  const [recurrence, setRecurrence] = useState<RecurrenceRule | null>(null);
  const [completionNotificationOverride, setCompletionNotificationOverride] =
    useState<boolean | undefined>();
  const [files, setFiles] = useState<Uploaded[]>(
    source
      ? (sourceAttachments ??
          snapshot.attachments.filter(
            (a) => a.targetType === "message" && a.targetId === source.id,
          ))
      : snapshot.attachments.filter(
          (a) => a.targetType === "task" && a.targetId === task?.id,
        ),
  );
  // As chosen, also in a project chosen before; categoryIds is what it comes
  // to in the current one.
  const [pickedCategories, setPickedCategories] = useState(
    (task ? task.categoryIds : initialCategoryIds) ?? [],
  );
  const categoriesIn = (picked: string[], projectId: string) =>
    categoriesInProject(picked, snapshot.categories ?? [], projectId).ids;
  const categoryIds = categoriesIn(pickedCategories, project);
  const [categoryForm, setCategoryForm] = useState<CategoryFormState>("empty");
  // Counts up when other content replaces the form's: a category being made
  // belongs to what it replaces.
  const [contentKey, setContentKey] = useState(0);
  function dropCategoryForm() {
    setCategoryForm("empty");
    setContentKey((key) => key + 1);
  }
  const [saving, setBusy] = useState(false),
    [uploading, setUploading] = useState(false),
    [errorRef, reveal] = useRevealPlanLimit<HTMLDivElement>(),
    [error, setError] = useState("");
  // A category being made belongs to the project chosen now: nothing changes
  // until it is there.
  const busy = saving || categoryForm === "saving";
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The saved draft this new task continues. Notes convert directly instead.
  const [draftRecord, setDraftRecord] = useState<TaskDraft | null>(null);
  const draftable = !task && !note;
  // The close question offers a draft only when one can be saved; while a
  // save runs, its buttons wait instead of disappearing.
  const canDraft = draftable && !disabled && !uploading;
  const deleteButton = useRef<HTMLButtonElement>(null);
  // The form's values, to tell whether closing loses input.
  const formValues: TaskFormValues = {
    project,
    title,
    description,
    status,
    priority,
    assignee,
    dueMode,
    date,
    time,
    startMode,
    startDate,
    startTime,
    recurrence,
    completionNotificationOverride,
    categories: categoryIds,
    files: files.map((file) => file.id),
  };
  // What the form started with; a loaded draft or the reloaded latest
  // content becomes the new start.
  const [startedValues, setStartedValues] = useState(formValues);
  // A file still uploading counts as input: it is not in `files` until done.
  const unsaved =
    uploading ||
    categoryForm !== "empty" ||
    comparable(formValues) !== comparable(startedValues);
  function close() {
    // A running save closes the dialog when it finishes; closing now would
    // let it close another one later. Say why the dialog stays.
    if (busy) {
      toast.info("保存中です。保存が終わるまでお待ちください。", {
        id: "task-dialog-saving",
      });
      return;
    }
    if (unsaved) setConfirmDiscard(true);
    else onClose();
  }
  const saveButton = useSingleTapSubmit();
  useEffect(() => {
    if (!confirmDelete) return;
    return () => deleteButton.current?.focus();
  }, [confirmDelete]);
  const operation = useOperation();
  // The draft save keeps its own operations (the save, and the fallback that
  // keeps the input as a new draft), so a task save in between never makes
  // their retries new ones.
  const pendingDraft = useRef<DraftPendingOperation | null>(null);
  const pendingFallback = useRef<DraftPendingOperation | null>(null);
  // The draft version found changed elsewhere, so a retry goes straight to
  // saving the input as a new draft.
  const staleRecord = useRef<string | null>(null);
  function draftFieldsNow() {
    const split = (mode: string, day: string, dateTime: string) =>
      mode === "time"
        ? { date: dateTime.slice(0, 10), time: dateTime.slice(11, 16) }
        : mode === "date"
          ? { date: day, time: "" }
          : { date: "", time: "" };
    const due = split(dueMode, date, time);
    const start = split(startMode, startDate, startTime);
    return taskDraftFields({
      title,
      description,
      status,
      priority,
      // Only someone in the project the draft is saved with.
      assigneeId:
        assignee &&
        snapshot.people.some(
          (person) => person.projectId === project && person.id === assignee,
        )
          ? assignee
          : null,
      startDate: start.date,
      startTime: start.time,
      dueDate: due.date,
      dueTime: due.time,
      recurrence,
      completionNotificationsEnabled: completionNotificationOverride,
      ...(snapshot.categories ? { categoryIds } : {}),
    });
  }
  function savedMessage(separate: boolean) {
    return `${
      separate
        ? "元の下書きがほかの端末で変更または削除されていたため、新しい下書きとして保存しました"
        : "下書きに保存しました"
    }${
      files.length && source
        ? "（添付ファイルとチャットの投稿とのリンクは保存されません）"
        : files.length
          ? "（添付ファイルは保存されません）"
          : source
            ? "（チャットの投稿とのリンクは保存されません）"
            : ""
    }`;
  }
  // Keeps what the form holds on the account, to finish later on any device.
  // "stay" keeps the dialog open, for opening another draft right after.
  async function saveAsDraft(then: "close" | "stay" = "close") {
    // The same as where it is offered: a file still uploading cannot go in.
    if (disabled || busy || uploading || !draftable) return false;
    if (categoryForm === "typed") {
      setError(UNFINISHED_CATEGORY_MESSAGE);
      return false;
    }
    setBusy(true);
    setError("");
    try {
      const input = {
        ...(draftRecord
          ? { id: draftRecord.id, version: draftRecord.version }
          : {}),
        projectId: project || null,
        fields: draftFieldsNow(),
      };
      // The same steps as on the phone: a draft changed elsewhere keeps the
      // input as a new one, and a resent save never makes a second draft.
      const { saved, separate } = await saveDraftKeepingInput({
        input,
        record: draftRecord,
        memory: {
          pending: pendingDraft,
          fallback: pendingFallback,
          stale: staleRecord,
        },
        save: (request) => api.drafts.save(request),
        newId: () => crypto.randomUUID(),
      });
      setDraftRecord(saved);
      // What was saved is now the starting point: closing without further
      // changes does not ask again.
      setStartedValues(formValues);
      toast.success(savedMessage(separate));
      if (then === "close") onClose();
      return true;
    } catch (cause) {
      // The close question stays open, with the reason, to try again.
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }
  function openDraft(next: TaskDraft) {
    const fields = next.fields;
    const target =
      next.projectId && snapshot.projects.some((p) => p.id === next.projectId)
        ? next.projectId
        : project;
    const values = {
      project: target,
      title: fields.title,
      description: fields.description,
      status: fields.status,
      priority: fields.priority,
      // Only someone in the project the draft opens in stays assigned.
      assignee:
        fields.assigneeId &&
        snapshot.people.some(
          (p) => p.projectId === target && p.id === fields.assigneeId,
        )
          ? fields.assigneeId
          : "",
      dueMode: fields.dueTime ? "time" : fields.dueDate ? "date" : "none",
      // The date stays under a time too, so switching to "date only" keeps it.
      date: fields.dueDate,
      time: fields.dueTime ? `${fields.dueDate}T${fields.dueTime}` : "",
      startMode: fields.startTime ? "time" : fields.startDate ? "date" : "none",
      startDate: fields.startDate,
      startTime: fields.startTime
        ? `${fields.startDate}T${fields.startTime}`
        : "",
      recurrence: fields.recurrence,
      completionNotificationOverride:
        fields.completionNotificationsEnabled ?? undefined,
      categories: categoriesIn(fields.categoryIds ?? [], target),
      files: [] as string[],
    };
    setProject(values.project);
    setTitle(values.title);
    setDescription(values.description);
    setStatus(values.status);
    setPriority(values.priority);
    setAssignee(values.assignee);
    setDueMode(values.dueMode);
    setDate(values.date);
    setTime(values.time);
    setStartMode(values.startMode);
    setStartDate(values.startDate);
    setStartTime(values.startTime);
    setRecurrence(values.recurrence);
    setCompletionNotificationOverride(values.completionNotificationOverride);
    setPickedCategories(fields.categoryIds ?? []);
    dropCategoryForm();
    setFiles([]);
    setError("");
    setDraftRecord(next);
    // In the same update as the values: closing right away asks nothing.
    setStartedValues(values);
  }
  const people = snapshot.people.filter((p) => p.projectId === project);
  // An existing task can be moved to another project by picking one.
  const moving = Boolean(task && project !== task.projectId);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (disabled || busy || uploading) return;
    if (categoryForm === "typed") {
      setError(UNFINISHED_CATEGORY_MESSAGE);
      return;
    }
    if (dueMode === "date" && !validDateOnly(date)) {
      setError("期限の日付を選択してください");
      return;
    }
    const dueAt =
      dueMode === "time" && time
        ? task?.dueAt && time === dateTimeInput(task.dueAt)
          ? task.dueAt
          : new Date(`${time}+09:00`).toJSON()
        : null;
    if (dueMode === "time" && !dueAt) {
      setError("有効な日時を指定してください");
      return;
    }
    if (startMode === "date" && !validDateOnly(startDate)) {
      setError("開始の日付を選択してください");
      return;
    }
    const startAt =
      startMode === "time" && startTime
        ? task?.startAt && startTime === dateTimeInput(task.startAt)
          ? task.startAt
          : new Date(`${startTime}+09:00`).toJSON()
        : null;
    if (startMode === "time" && !startAt) {
      setError("開始の有効な日時を指定してください");
      return;
    }
    const parsed = taskCreationSchema.safeParse({
      title,
      description,
      status,
      priority,
      assigneeId: assignee || null,
      startDate: startMode === "date" ? startDate || null : null,
      startAt,
      dueDate: dueMode === "date" ? date || null : null,
      dueAt: dueAt,
      attachmentIds: files.map((f) => f.id),
      recurrence: task ? undefined : recurrence,
      completionNotificationsEnabled: task
        ? undefined
        : completionNotificationOverride,
      // Without a list of categories (an old cache) the saved ones stay.
      categoryIds: snapshot.categories ? categoryIds : undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (task) {
        const input = {
          ...parsed.data,
          ...(moving ? { projectId: project } : {}),
          id: task.id,
          version,
        };
        await api.tasks.update({ ...input, operationId: operation(input) });
        toast.success("タスクを更新しました");
        await onSaved();
      } else {
        const input = {
          ...parsed.data,
          projectId: project,
          ...(source ? { sourceMessageId: source.id } : {}),
          // Finishing a draft removes it.
          ...(draftRecord && !note ? { draftId: draftRecord.id } : {}),
        };
        const result = note
          ? await api.notes.convert({
              ...input,
              noteId: note.id,
              noteVersion: note.version,
              operationId: operation({
                ...input,
                noteId: note.id,
                noteVersion: note.version,
              }),
            })
          : await api.tasks.create({ ...input, operationId: operation(input) });
        toast.success(
          result.reused
            ? "すでにタスクに変換されています"
            : recurrence
              ? "初回のタスクと繰り返し設定を保存しました"
              : "タスクを追加しました",
        );
        await onSaved(result.id);
      }
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      reveal(err);
      await onSaved();
    } finally {
      setBusy(false);
    }
  }
  function reload() {
    // An upload still running would bring the replaced attachments back.
    if (!task || busy || disabled || uploading || retryingRead) return;
    // The latest content includes the task's project: a chosen move is undone.
    const values = {
      project: task.projectId,
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      assignee: task.assigneeId ?? "",
      dueMode: task.dueAt ? "time" : task.dueDate ? "date" : "none",
      date: task.dueDate ?? "",
      time: dateTimeInput(task.dueAt),
      startMode: task.startAt ? "time" : task.startDate ? "date" : "none",
      startDate: task.startDate ?? "",
      startTime: dateTimeInput(task.startAt),
      recurrence,
      completionNotificationOverride,
      categories: categoriesIn(task.categoryIds ?? [], task.projectId),
    };
    const latestFiles = snapshot.attachments.filter(
      (a) => a.targetType === "task" && a.targetId === task.id,
    );
    setProject(values.project);
    setTitle(values.title);
    setDescription(values.description);
    setStatus(values.status);
    setPriority(values.priority);
    setAssignee(values.assignee);
    setDueMode(values.dueMode);
    setDate(values.date);
    setTime(values.time);
    setFiles(latestFiles);
    setPickedCategories(task.categoryIds ?? []);
    dropCategoryForm();
    setStartMode(values.startMode);
    setStartDate(values.startDate);
    setStartTime(values.startTime);
    setVersion(task.version);
    setError("");
    // The latest content is the new starting point: closing asks nothing.
    setStartedValues({
      ...values,
      files: latestFiles.map((file) => file.id),
    });
  }
  async function remove() {
    if (!task || !confirmDelete || disabled || busy || uploading) return;
    setBusy(true);
    setError("");
    try {
      const input = { id: task.id, version };
      await api.tasks.delete({
        ...input,
        operationId: operation(input),
      });
      toast.success("タスクを削除しました");
      await onSaved();
      onClose();
    } catch (err) {
      setConfirmDelete(false);
      setError(errorMessage(err));
      try {
        await onSaved();
      } catch (refreshError) {
        setError(
          `${errorMessage(err)} 最新の内容の取得にも失敗しました。${errorMessage(refreshError)}`,
        );
      }
    } finally {
      setBusy(false);
    }
  }
  async function toggleCompleted() {
    if (!task || busy || disabled || uploading) return;
    const target = task.status === "done" ? "todo" : "done";
    const input = { id: task.id, version, status: target as Status };
    setBusy(true);
    setError("");
    try {
      const result = await api.tasks.setStatus({
        ...input,
        operationId: operation(input),
      });
      setVersion(result.version);
      setStatus(target);
      // Already saved, so it is not a change to lose; the other fields are.
      setStartedValues((values) => ({ ...values, status: target }));
      toast.success(
        target === "done"
          ? "タスクを完了しました"
          : "タスクを未着手に戻しました",
      );
      await onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
      await onSaved();
    } finally {
      setBusy(false);
    }
  }
  const linkedSourceId = task?.sourceMessageId ?? source?.id;
  const detailDialog = (
    <Modal
      title={
        task
          ? "タスクの詳細"
          : note
            ? "メモからタスクを作成"
            : source
              ? "チャットからタスクを作成"
              : "新しいタスク"
      }
      drawer
      onClose={close}
    >
      <form onSubmit={save} className="task-form">
        {/* A task made from a chat post keeps that post: other drafts are
            not offered there, so none of them gets linked to it. */}
        {draftable && !source && (
          <TaskDraftPanel
            projects={snapshot.projects}
            disabled={disabled}
            uploading={uploading}
            saving={busy}
            unsaved={unsaved}
            currentDraftId={draftRecord?.id}
            onOpen={openDraft}
            onSaveCurrent={() => saveAsDraft("stay")}
          />
        )}
        {note && (
          <p className="note-sharing-hint">
            作成したタスクは、選択したプロジェクトのメンバーに共有されます。元のメモは自分だけのメモとして残ります。
          </p>
        )}
        {task && (
          <Button
            type="button"
            className="task-complete-button"
            variant={task.status === "done" ? "outline" : "default"}
            disabled={disabled || busy || uploading}
            onClick={() => void toggleCompleted()}
          >
            <CheckCircle2 size={18} />
            {task.status === "done"
              ? "完了済み · 未着手に戻す"
              : "このタスクを完了する"}
          </Button>
        )}
        {readError && (
          <div className="form-error" role="alert">
            <p>
              詳細の再取得に失敗しました。入力内容は保持しています。{readError}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={onRetryRead}
              disabled={retryingRead}
            >
              詳細を再読み込み
            </Button>
          </div>
        )}
        <label className="sr-only" htmlFor="task-title">
          タスク名
        </label>
        <input
          id="task-title"
          className="task-title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="何をしますか？"
          maxLength={200}
          required
          disabled={disabled || busy}
        />
        <Field label="説明">
          <textarea
            className="description-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="補足や、進めるために必要なことを…"
            rows={6}
            maxLength={10000}
            disabled={disabled || busy}
          />
        </Field>
        <div className="task-properties">
          <Field label="プロジェクト">
            <select
              value={project}
              onChange={(e) => {
                const next = e.target.value;
                setProject(next);
                if (task) {
                  // Moving keeps the attachments (they move with the task) and
                  // the assignee when they are in the new project too.
                  if (
                    !snapshot.people.some(
                      (p) => p.projectId === next && p.id === assignee,
                    )
                  )
                    setAssignee("");
                  return;
                }
                setAssignee("");
                setFiles([]);
                setCompletionNotificationOverride(undefined);
              }}
              disabled={
                (!task && (!!source || files.length > 0)) ||
                disabled ||
                busy ||
                uploading
              }
            >
              {snapshot.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          {moving && (
            <p className="note-sharing-hint task-move-note" role="status">
              保存すると「
              {snapshot.projects.find((p) => p.id === project)?.name}
              」に移動し、そのメンバーに共有されます。添付ファイルも一緒に移ります。
              {task?.sourceMessageId
                ? "元のチャットの投稿とのリンクは外れます。"
                : ""}
              {task?.recurringTaskId
                ? "定期タスクとのつながりは外れ、このタスクだけが移ります。"
                : ""}
            </p>
          )}
          <TaskCategoryField
            key={contentKey}
            snapshot={snapshot}
            projectId={project}
            picked={pickedCategories}
            onPick={setPickedCategories}
            disabled={disabled || busy || !project}
            onRefresh={() => onSaved()}
            onFormState={setCategoryForm}
          />
          <Field label="ステータス">
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              disabled={disabled || busy}
            >
              {Object.entries(STATUS_LABELS).map(([v, l]) => (
                <option value={v} key={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="優先度">
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as typeof priority)}
              disabled={disabled || busy}
            >
              {Object.entries(PRIORITY_LABELS).map(([v, l]) => (
                <option value={v} key={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="担当者">
            <select
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
              disabled={disabled || busy}
            >
              <option value="">未割り当て</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="開始">
            <div className="deadline-input">
              <select
                value={startMode}
                onChange={(e) => setStartMode(e.target.value)}
                disabled={disabled || busy}
              >
                <option value="none">開始日なし</option>
                <option value="date">日付を指定</option>
                <option value="time">日時を指定</option>
              </select>
              {startMode === "date" && (
                <DateField
                  label="開始の日付"
                  value={startDate}
                  onChange={(value) => {
                    setStartDate(value);
                    if (!value) setStartMode("none");
                  }}
                  disabled={disabled || busy}
                />
              )}{" "}
              {startMode === "time" && (
                <div className="deadline-timed-fields">
                  <DateField
                    label="開始の日時の日付（日本時間）"
                    value={startTime.slice(0, 10)}
                    onChange={(date) => {
                      setStartTime(
                        date ? `${date}T${startTime.slice(11) || "09:00"}` : "",
                      );
                      if (!date) setStartMode("none");
                    }}
                    disabled={disabled || busy}
                  />
                  <input
                    aria-label="開始の時刻（日本時間）"
                    type="time"
                    value={startTime.slice(11)}
                    onChange={(event) =>
                      setStartTime(
                        `${startTime.slice(0, 10)}T${event.target.value}`,
                      )
                    }
                    required
                    disabled={disabled || busy || !startTime.slice(0, 10)}
                  />
                </div>
              )}
            </div>
          </Field>
          <Field label="期限">
            <div className="deadline-input">
              <select
                value={dueMode}
                onChange={(e) => setDueMode(e.target.value)}
                disabled={disabled || busy}
              >
                <option value="none">期限なし</option>
                <option value="date">日付を指定</option>
                <option value="time">日時を指定</option>
              </select>
              {dueMode === "date" && (
                <DateField
                  value={date}
                  onChange={(value) => {
                    setDate(value);
                    if (!value) setDueMode("none");
                  }}
                  disabled={disabled || busy}
                />
              )}{" "}
              {dueMode === "time" && (
                <div className="deadline-timed-fields">
                  <DateField
                    label="期限の日時の日付（日本時間）"
                    value={time.slice(0, 10)}
                    onChange={(date) => {
                      setTime(
                        date ? `${date}T${time.slice(11) || "09:00"}` : "",
                      );
                      if (!date) setDueMode("none");
                    }}
                    disabled={disabled || busy}
                  />
                  <input
                    aria-label="期限の時刻（日本時間）"
                    type="time"
                    value={time.slice(11)}
                    onChange={(event) =>
                      setTime(`${time.slice(0, 10)}T${event.target.value}`)
                    }
                    required
                    disabled={disabled || busy || !time.slice(0, 10)}
                  />
                </div>
              )}
            </div>
          </Field>
        </div>
        {task ? (
          <CompletionNotificationSetting
            snapshot={snapshot}
            target={{ taskId: task.id }}
            disabled={disabled || busy}
            onSaved={onSaved}
          />
        ) : (
          <section className="completion-notification-setting">
            <label className="completion-notification-label">
              <input
                type="checkbox"
                checked={
                  completionNotificationOverride ??
                  snapshot.projects.find((item) => item.id === project)
                    ?.completionNotificationsEnabled ??
                  false
                }
                disabled={disabled || busy}
                onChange={(event) =>
                  setCompletionNotificationOverride(event.target.checked)
                }
              />
              <strong>タスクの完了を通知する</strong>
            </label>
            <p className="form-hint">
              自分用の設定です。他のメンバーが完了したときに通知します。初期値はプロジェクトの通知設定を使います。
            </p>
          </section>
        )}
        {!task && (
          <RecurrenceFields
            value={recurrence}
            onChange={(value) => {
              setRecurrence(value);
              if (value && dueMode === "none") setDueMode("date");
            }}
            anchor={{
              dueDate: dueMode === "date" ? date : null,
              dueAt:
                dueMode === "time" && time
                  ? new Date(`${time}+09:00`).toJSON()
                  : null,
            }}
            disabled={disabled || busy}
          />
        )}
        {task?.recurringTaskId && (
          <p className="form-hint">
            定期タスクの1回分です。編集はこのタスクだけに反映されます。今後の自動追加は、設定の「定期タスクの管理」から編集・停止・再開できます。
          </p>
        )}
        <UploadField
          // New files go to the task's current project; a move takes them along.
          projectId={task?.projectId ?? project}
          files={files}
          setFiles={setFiles}
          disabled={disabled || busy}
          onBusy={setUploading}
          lockedIds={
            source
              ? snapshot.attachments
                  .filter(
                    (a) =>
                      a.targetType === "message" && a.targetId === source.id,
                  )
                  .map((a) => a.id)
              : []
          }
        />
        <p className="form-hint">
          タスクの添付は、タスクの完了後7日間保存します。
        </p>
        {task && (
          <AttachmentList
            attachments={snapshot.attachments.filter(
              (a) =>
                a.targetType === "task" &&
                a.targetId === task.id &&
                files.some((f) => f.id === a.id),
            )}
          />
        )}
        {linkedSourceId && (
          <button
            type="button"
            className="source-link"
            onClick={() => onSource(linkedSourceId)}
            disabled={disabled || busy}
          >
            <ArrowUpRight size={15} />
            元のチャットを開く
          </button>
        )}
        {source && (
          <p className="form-hint">
            登録時の内容を引き継ぎます。登録後の投稿とタスクはそれぞれ編集できます。
          </p>
        )}
        {error && (
          <div ref={errorRef} role="alert" className="form-error">
            {error}
            {task && (
              <button
                type="button"
                onClick={reload}
                disabled={busy || disabled || uploading || retryingRead}
              >
                最新の内容を読み込む（入力内容は置き換わります）
              </button>
            )}
          </div>
        )}
        <div className="dialog-actions">
          {task && (
            <Button
              ref={deleteButton}
              type="button"
              variant="ghost"
              className="delete-button"
              onClick={() => setConfirmDelete(true)}
              disabled={disabled || busy || uploading}
            >
              <Trash2 size={15} />
              削除
            </Button>
          )}
          <span className="save-note">
            <CalendarDays size={13} />
            日本時間
          </span>
          {draftable && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled || busy || uploading}
              onClick={() => void saveAsDraft()}
            >
              {draftRecord
                ? "下書きを更新して閉じる"
                : "下書きに保存して閉じる"}
            </Button>
          )}
          <Button
            type="submit"
            className="primary-button"
            disabled={disabled || busy || uploading || !project}
            {...saveButton}
          >
            {busy && <LoaderCircle size={15} className="spin" />}
            {task ? "変更を保存" : "タスクを作成"}
          </Button>
        </div>
      </form>
    </Modal>
  );
  return (
    <>
      {detailDialog}
      {confirmDiscard && (
        <Modal title="未保存の変更" onClose={() => setConfirmDiscard(false)}>
          <div className="modal-body stack-form">
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <p>
              {task
                ? "変更を保存せずに閉じますか？"
                : "入力した内容を保存せずにタスクの作成をやめますか？"}
              {canDraft ? "下書きに保存すると、あとで続きを書けます。" : ""}
              {canDraft && files.length
                ? "添付ファイルは下書きに保存されません。"
                : ""}
              {canDraft && source
                ? "チャットの投稿とのリンクは下書きに保存されません。"
                : ""}
            </p>
            <div className="form-actions">
              <Button
                variant="outline"
                onClick={() => setConfirmDiscard(false)}
              >
                編集を続ける
              </Button>
              {/* Offered only when it works, like the hint above it. */}
              {canDraft && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void saveAsDraft()}
                >
                  下書きに保存
                </Button>
              )}
              <Button disabled={busy} onClick={onClose}>
                保存せずに閉じる
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {confirmDelete && task && (
        <Modal
          title="タスクを削除"
          onClose={() => !busy && setConfirmDelete(false)}
        >
          <div className="modal-body task-delete-confirm">
            <p>このタスクを削除しますか？</p>
            <p className="task-delete-title">{task.title}</p>
            <p className="form-hint">
              チーム全員の共有データから削除されます。この操作は取り消せません。
            </p>
            <div className="task-delete-actions">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmDelete(false)}
              >
                キャンセル
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={disabled || busy || uploading}
                onClick={() => void remove()}
              >
                {busy ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <Trash2 size={15} />
                )}
                {busy ? "削除中…" : "タスクを削除する"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
