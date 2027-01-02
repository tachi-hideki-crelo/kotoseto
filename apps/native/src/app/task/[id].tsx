import {
  type Attachment,
  categoriesInProject,
  idSchema,
  PRIORITY_LABELS,
  type Priority,
  prioritySchema,
  type RecurrenceRule,
  STATUS_LABELS,
  type Status,
  sameRecurrence,
  type Task,
  type TaskDraft,
  taskCreationSchema,
  taskDraftFields,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AttachmentField } from "../../components/AttachmentField";
import { CompletionNotificationSetting } from "../../components/CompletionNotificationSetting";
import { DateField } from "../../components/DateField";
import { RecurrenceFields } from "../../components/RecurrenceFields";
import { TaskCategoryField } from "../../components/TaskCategoryField";
import { TaskDraftList } from "../../components/TaskDraftList";
import { TimeField } from "../../components/TimeField";
import { api, errorMessage } from "../../lib/api";
import type { UploadedFile } from "../../lib/attachments";
import { validCalendarDate } from "../../lib/calendar-route";
import {
  deadlineFields,
  deadlineInput,
  deadlineTimeInput,
} from "../../lib/deadline-input";
import { saveDraftKeepingInput } from "../../lib/draft-save";
import { ipadContentWidth } from "../../lib/ipad-layout";
import {
  useKeyboardSafeEdges,
  useRevealFocusedInput,
} from "../../lib/keyboard-safe-area";
import { operationFor, type PendingOperation } from "../../lib/operation";
import {
  draftLoadKey,
  draftRouteState,
  isNotFound,
  isRetryableFetchError,
  type LoadedDraft,
} from "../../lib/task-draft-route";
import {
  pickedKey,
  taskEditValues,
  taskEditValuesChanged,
} from "../../lib/task-edit-values";
import { editorProjectId, projectChoices } from "../../lib/task-project";
import {
  type FetchedMessage,
  taskDraftFromSource,
  taskSource,
} from "../../lib/task-source";
import { type AppColors, useThemedStyles } from "../../lib/theme";
import { normalizeTimeInput } from "../../lib/time-input";
import { useWorkspace } from "../../lib/workspace";

type RouteParams = {
  id: string;
  projectId?: string;
  projectIds?: string;
  sourceMessageId?: string;
  dueDate?: string;
  assigneeId?: string;
  priority?: string;
  // A saved draft to continue (new tasks only).
  draftId?: string;
};

export default function TaskEditorRoute() {
  const params = useLocalSearchParams<RouteParams>();
  const workspace = useWorkspace();
  const { userId } = workspace;
  const { colors, styles } = useThemedStyles(createStyles);
  const draftId = params.id === "new" ? params.draftId : undefined;
  const [loaded, setLoaded] = useState<LoadedDraft<TaskDraft> | null>(null);
  // Bumped by "try again" to fetch the draft once more.
  const [attempt, setAttempt] = useState(0);
  const { sessionPending } = workspace;
  const loadKey = draftLoadKey(draftId, userId);
  // Each try fetches anew, so "try again" runs the fetch once more.
  const fetchKey = loadKey && `${loadKey}:${attempt}`;
  // The fetch a result was applied for. The draft is fetched once per person
  // and try: a session checked again later never moves the form's starting
  // values to a version changed elsewhere.
  const fetchedFor = useRef<string | null>(null);
  useEffect(() => {
    // Before the session is known (a cold start from a link), the request
    // would be refused; it runs once the session is settled, and again for
    // another signed-in person or another try.
    if (!draftId || !loadKey || !fetchKey || sessionPending) return;
    if (fetchedFor.current === fetchKey) return;
    let current = true;
    void api.drafts
      .get({ id: draftId })
      .then((draft) => {
        if (!current) return;
        fetchedFor.current = fetchKey;
        setLoaded({ key: loadKey, draft });
      })
      .catch((cause) => {
        if (!current) return;
        fetchedFor.current = fetchKey;
        if (isNotFound(cause)) setLoaded({ key: loadKey, draft: null });
        else
          setLoaded({
            key: loadKey,
            draft: null,
            error: errorMessage(cause),
            retryable: isRetryableFetchError(cause),
          });
      });
    return () => {
      current = false;
    };
  }, [draftId, loadKey, fetchKey, sessionPending]);
  const state = draftRouteState({
    draftId,
    userId,
    sessionPending,
    loaded,
    workspace: {
      hasData: Boolean(workspace.data),
      loading: workspace.loading,
      error: workspace.error,
    },
  });
  if (state.kind === "loading")
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.foreground} />
        <Text style={styles.note}>下書きを読み込んでいます</Text>
      </SafeAreaView>
    );
  if (state.kind === "error")
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.error}>{state.message}</Text>
        {state.retry && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setLoaded(null);
              setAttempt((value) => value + 1);
            }}
          >
            <Text style={styles.link}>もう一度試す</Text>
          </Pressable>
        )}
        {state.gone && (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              router.replace({
                pathname: "/task/[id]",
                // The view's context stays, as when a draft is opened.
                params: {
                  id: "new",
                  ...(params.projectId ? { projectId: params.projectId } : {}),
                  ...(params.projectIds
                    ? { projectIds: params.projectIds }
                    : {}),
                  ...(params.dueDate ? { dueDate: params.dueDate } : {}),
                  ...(params.priority ? { priority: params.priority } : {}),
                  ...(params.assigneeId
                    ? { assigneeId: params.assigneeId }
                    : {}),
                },
              })
            }
          >
            <Text style={styles.link}>新しいタスクを作成</Text>
          </Pressable>
        )}
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>戻る</Text>
        </Pressable>
      </SafeAreaView>
    );
  return (
    <TaskEditor
      key={`${userId ?? "anonymous"}:${params.id}:${params.sourceMessageId ?? ""}:${params.projectId ?? ""}:${params.projectIds ?? ""}:${params.dueDate ?? ""}:${draftId ?? ""}`}
      params={params}
      // Only the draft this route names; an earlier one is never carried over.
      savedDraft={
        state.kind === "ready" && loaded && loaded.key === loadKey
          ? (loaded.draft ?? undefined)
          : undefined
      }
    />
  );
}

// Said once the screen has closed: why a second draft now exists.
function noticeSeparateDraft() {
  Alert.alert(
    "新しい下書きとして保存しました",
    "元の下書きがほかの端末で変更または削除されていたため、新しい下書きとして保存しました。",
  );
}

function TaskEditor({
  params,
  savedDraft,
}: {
  params: RouteParams;
  savedDraft?: TaskDraft;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  const editing = params.id !== "new";
  const [completionNotificationOverride, setCompletionNotificationOverride] =
    useState<boolean | undefined>(
      savedDraft?.fields.completionNotificationsEnabled ?? undefined,
    );
  const cachedTask = snapshot?.tasks.find((item) => item.id === params.id);
  const [fetchedTask, setFetchedTask] = useState<{
    task: Task;
    attachments: Attachment[];
  } | null>(null);
  const task =
    cachedTask ??
    (fetchedTask?.task.id === params.id ? fetchedTask.task : null);
  const [fetchedSource, setFetchedSource] = useState<FetchedMessage | null>(
    null,
  );
  const resolvedSource = taskSource(
    snapshot ?? null,
    params.sourceMessageId,
    fetchedSource,
  );
  const source = resolvedSource?.message;
  // Without a project in the route (the "all" view), start on the first project
  // but let the user pick one while creating a task directly.
  const draftProject =
    savedDraft?.projectId &&
    snapshot?.projects.some((item) => item.id === savedDraft.projectId)
      ? savedDraft.projectId
      : undefined;
  const [chosenProjectId, setChosenProjectId] = useState(
    draftProject ?? params.projectId,
  );
  const viewChoices = projectChoices(
    snapshot?.projects ?? [],
    params.projectIds,
  );
  // A draft's own project stays choosable even outside the view's list.
  const draftChoice = snapshot?.projects.find(
    (item) => item.id === draftProject,
  );
  const choices =
    draftChoice && !viewChoices.some((item) => item.id === draftChoice.id)
      ? [...viewChoices, draftChoice]
      : viewChoices;
  const projectId = editorProjectId({
    taskProjectId: task?.projectId,
    sourceProjectId: source?.projectId,
    chosenProjectId,
    waitingForSource: Boolean(params.sourceMessageId),
    editing,
    choices,
  });
  const project = snapshot?.projects.find((item) => item.id === projectId);
  // Editing can move the task to another project. Attachments keep uploading
  // to the task's current project and move with it when it is saved.
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const destination =
    (editing && moveTo
      ? snapshot?.projects.find((item) => item.id === moveTo)
      : undefined) ?? project;
  const moving = Boolean(
    editing && destination && project && destination.id !== project.id,
  );
  const sourceFiles = resolvedSource?.attachments ?? [];
  const sourceAttachmentIds = sourceFiles.map((file) => file.id);
  const remoteFiles =
    fetchedTask && fetchedTask.task.id === task?.id
      ? fetchedTask.attachments
      : [];
  const baseFiles: UploadedFile[] = editing
    ? [
        ...(snapshot?.attachments.filter(
          (file) => file.targetType === "task" && file.targetId === task?.id,
        ) ?? []),
        ...remoteFiles.filter(
          (file) =>
            !snapshot?.attachments.some((cached) => cached.id === file.id),
        ),
      ]
    : sourceFiles;
  const [addedFiles, setAddedFiles] = useState<UploadedFile[]>([]);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const files = [
    ...baseFiles.filter((file) => !removedIds.includes(file.id)),
    ...addedFiles.filter(
      (file) => !baseFiles.some((base) => base.id === file.id),
    ),
  ];
  const fromSource = taskDraftFromSource(source);
  const kept = savedDraft?.fields;
  // What a new task starts with: the saved draft, else the chat post and route.
  const initialTitle = kept?.title ?? fromSource.title;
  const initialDescription = kept?.description ?? fromSource.description;
  const initialStatus: Status = kept?.status ?? "todo";
  const [title, setTitle] = useState(task?.title ?? initialTitle);
  const [description, setDescription] = useState(
    task?.description ?? initialDescription,
  );
  const [status, setStatus] = useState<Status>(task?.status ?? initialStatus);
  const requestedPriority = prioritySchema.safeParse(params.priority);
  const initialPriority: Priority =
    kept?.priority ??
    (!editing && requestedPriority.success ? requestedPriority.data : "none");
  const initialAssigneeId =
    kept?.assigneeId !== undefined
      ? // Only someone in the project the draft opens in stays assigned.
        kept.assigneeId &&
        snapshot?.people.some(
          (person) =>
            person.projectId === projectId && person.id === kept.assigneeId,
        )
        ? kept.assigneeId
        : null
      : !editing && idSchema.safeParse(params.assigneeId).success
        ? (params.assigneeId ?? null)
        : null;
  const [priority, setPriority] = useState<Priority>(
    task?.priority ?? initialPriority,
  );
  // What the form started with, kept as it was: a workspace update while
  // typing (a project or member removed) never counts as a change.
  const [startingAssigneeId] = useState(initialAssigneeId);
  const [startingProjectId] = useState(draftProject ?? params.projectId);
  const [assigneeId, setAssigneeId] = useState(
    task?.assigneeId ?? initialAssigneeId,
  );
  // A draft's own deadline, even none, wins over the route's, like its
  // other fields.
  const initialDueDate =
    deadlineInput(task) ||
    (kept
      ? kept.dueDate
      : !editing && validCalendarDate(params.dueDate ?? "")
        ? (params.dueDate ?? "")
        : "");
  const initialDueTime = kept?.dueTime ?? "";
  const initialStartDate = kept?.startDate ?? "";
  const initialStartTime = kept?.startTime ?? "";
  const [dueDate, setDueDate] = useState(initialDueDate);
  const [dueTime, setDueTime] = useState(
    task ? deadlineTimeInput(task) : initialDueTime,
  );
  const [startDate, setStartDate] = useState(
    task
      ? deadlineInput({
          dueDate: task.startDate ?? null,
          dueAt: task.startAt ?? null,
        })
      : initialStartDate,
  );
  const [startTime, setStartTime] = useState(
    task
      ? deadlineTimeInput({
          dueDate: task.startDate ?? null,
          dueAt: task.startAt ?? null,
        })
      : initialStartTime,
  );
  const initialCategoryIds = kept?.categoryIds ?? [];
  // As chosen, also in a project chosen before; see categoriesInProject.
  const [pickedCategories, setPickedCategories] = useState(
    task ? (task.categoryIds ?? []) : initialCategoryIds,
  );
  const [addingCategory, setAddingCategory] = useState(false);
  const categoryIdsIn = (target: { id: string }) =>
    // Without a list of categories (an old cache) the saved ones stay.
    snapshot?.categories &&
    categoriesInProject(pickedCategories, snapshot.categories, target.id).ids;
  const [baseVersion, setBaseVersion] = useState(task?.version ?? 0);
  // What editing a task started with; null until the task is loaded.
  const [startedValues, setStartedValues] = useState(
    task ? taskEditValues(task) : null,
  );
  const [recurrence, setRecurrence] = useState<RecurrenceRule | null>(
    kept?.recurrence ?? null,
  );
  // The draft this new task continues, once saved or opened.
  const [draftRecord, setDraftRecord] = useState<TaskDraft | null>(
    savedDraft ?? null,
  );
  const [draftsOpen, setDraftsOpen] = useState(false);
  const pendingDraft = useRef<PendingOperation | null>(null);
  // Its own operation, so a retried fallback save never makes a third draft.
  const pendingFallback = useRef<PendingOperation | null>(null);
  // The draft version found changed elsewhere, so a retry goes straight to
  // saving the input as a new draft.
  const staleRecord = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Which save is running, so only that button says it is saving.
  const [savingDraft, setSavingDraft] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Kept after a failure whose outcome is unknown: the delete may have gone
  // through with only its answer lost. A refused one (a conflict) clears it.
  const [deleteSent, setDeleteSent] = useState(false);
  const goneAfterDelete = editing && !task && deleteSent;
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingSave = useRef<PendingOperation | null>(null);
  const pendingStatus = useRef<PendingOperation | null>(null);
  const pendingDelete = useRef<PendingOperation | null>(null);
  // Two confirmations opened by a quick double tap must not both delete, or
  // the second would close the screen behind this one.
  const deleteStarted = useRef(false);
  const form = useRef<ScrollViewInstance>(null);
  const safeEdges = useKeyboardSafeEdges();
  const formContent = useRevealFocusedInput(form);
  const initialized = useRef(
    Boolean(
      task || (!editing && snapshot && (!params.sourceMessageId || source)),
    ),
  );
  // Leaving with unsaved input asks first: the back button, the swipe and
  // the Android back key all go through this. A finished save skips it.
  const [leaving, setLeaving] = useState(false);
  // A file still uploading counts as input: it is not in addedFiles until done.
  const unsavedNewTask =
    !editing &&
    (uploading ||
      title !== initialTitle ||
      description !== initialDescription ||
      status !== initialStatus ||
      priority !== initialPriority ||
      assigneeId !== startingAssigneeId ||
      dueDate !== initialDueDate ||
      dueTime !== initialDueTime ||
      pickedKey(pickedCategories) !== pickedKey(initialCategoryIds) ||
      startDate !== initialStartDate ||
      startTime !== initialStartTime ||
      !sameRecurrence(recurrence, kept?.recurrence ?? null) ||
      completionNotificationOverride !==
        (kept?.completionNotificationsEnabled ?? undefined) ||
      addedFiles.length > 0 ||
      removedIds.length > 0 ||
      chosenProjectId !== startingProjectId);
  const unsavedEdit =
    editing &&
    (uploading ||
      moving ||
      addedFiles.length > 0 ||
      removedIds.length > 0 ||
      taskEditValuesChanged(startedValues, {
        title,
        description,
        status,
        priority,
        assigneeId,
        startDate,
        startTime,
        dueDate,
        dueTime,
        categories: pickedKey(pickedCategories),
      }));
  // Leaving is held while a save runs too, even with nothing unsaved: the
  // save closes this screen when it finishes and must not close another.
  // The guard has to be off before the held action is repeated.
  // Once a deleted task is gone, its edits are nothing to ask about.
  const holding =
    (unsavedNewTask || (unsavedEdit && !goneAfterDelete) || busy) && !leaving;
  const releaseHold = usePreventRemove(holding, ({ repeat }) => {
    // A save still running would finish after leaving "without saving".
    if (busy) {
      if (deleting)
        Alert.alert("削除中です", "削除が終わるまでお待ちください。");
      else Alert.alert("保存中です", "保存が終わるまでお待ちください。");
      return;
    }
    if (editing) {
      Alert.alert("未保存の変更", "変更を保存せずに閉じますか？", [
        { text: "編集を続ける", style: "cancel" },
        {
          text: "保存せずに閉じる",
          style: "destructive",
          onPress: () => {
            setLeaving(true);
            repeat();
          },
        },
      ]);
      return;
    }
    // A file still uploading cannot go into a draft; finish or cancel it first.
    // Not while the task itself is being saved either.
    const canDraft = workspace.editable && !uploading && !busy;
    Alert.alert(
      "未保存の変更",
      `入力した内容を保存せずにタスクの作成をやめますか？${
        canDraft
          ? `下書きに保存すると、あとで続きを書けます。${
              files.length ? "添付ファイルは下書きに保存されません。" : ""
            }${
              params.sourceMessageId
                ? "チャットの投稿とのリンクは下書きに保存されません。"
                : ""
            }`
          : ""
      }`,
      [
        { text: "編集を続ける", style: "cancel" },
        ...(canDraft
          ? [
              {
                text: "下書きに保存",
                onPress: () =>
                  void saveAsDraft().then((saved) => {
                    if (!saved) return;
                    setLeaving(true);
                    repeat();
                    if (saved === "separate") noticeSeparateDraft();
                  }),
              },
            ]
          : []),
        {
          text: "保存せずに閉じる",
          style: "destructive",
          onPress: () => {
            setLeaving(true);
            repeat();
          },
        },
      ],
    );
  });

  // Keeps what the form holds on the account, to finish later on any device.
  // "separate" when the input went into a new draft because the one it
  // updates was changed elsewhere.
  async function saveAsDraft(): Promise<false | "saved" | "separate"> {
    // The same as where it is offered: a file still uploading cannot go in.
    if (!workspace.editable || busy || uploading) return false;
    setBusy(true);
    setSavingDraft(true);
    setError(null);
    try {
      const input = {
        ...(draftRecord
          ? { id: draftRecord.id, version: draftRecord.version }
          : {}),
        projectId: project?.id ?? null,
        fields: taskDraftFields({
          title,
          description,
          status,
          priority,
          // Only someone in the project the draft is saved with.
          assigneeId:
            assigneeId &&
            snapshot?.people.some(
              (person) =>
                person.projectId === project?.id && person.id === assigneeId,
            )
              ? assigneeId
              : null,
          // A time typed but not yet tidied (the field tidies it on blur)
          // is kept the way the task save would read it.
          startDate,
          startTime: normalizeTimeInput(startTime),
          dueDate,
          dueTime: normalizeTimeInput(dueTime),
          recurrence,
          completionNotificationsEnabled: completionNotificationOverride,
          categoryIds: project && categoryIdsIn(project),
        }),
      };
      const { saved, separate } = await saveDraftKeepingInput({
        input,
        record: draftRecord,
        memory: {
          pending: pendingDraft,
          fallback: pendingFallback,
          stale: staleRecord,
        },
        save: (request) => api.drafts.save(request),
        newId: Crypto.randomUUID,
      });
      setDraftRecord(saved);
      return separate ? "separate" : "saved";
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
      setSavingDraft(false);
    }
  }

  useEffect(() => {
    if (
      !editing ||
      !snapshot ||
      !workspace.editable ||
      cachedTask ||
      fetchedTask?.task.id === params.id ||
      !workspace.online
    )
      return;
    let current = true;
    void api.tasks
      .get({ id: params.id })
      .then((result) => {
        if (current) {
          setFetchedTask(result);
          setError(null);
        }
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [
    cachedTask,
    editing,
    fetchedTask,
    params.id,
    snapshot,
    workspace.editable,
    workspace.online,
  ]);

  useEffect(() => {
    if (
      editing ||
      !params.sourceMessageId ||
      fetchedSource ||
      !workspace.online ||
      snapshot?.messages.some(
        (message) => message.id === params.sourceMessageId,
      )
    )
      return;
    let current = true;
    void api.messages
      .get({ id: params.sourceMessageId })
      .then((result) => {
        if (current) setFetchedSource(result);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [
    editing,
    fetchedSource,
    params.sourceMessageId,
    snapshot?.messages,
    workspace.online,
  ]);

  const showTask = useCallback((shown: Task) => {
    const values = taskEditValues(shown);
    setTitle(values.title);
    setDescription(values.description);
    setStatus(values.status);
    setPriority(values.priority);
    setAssigneeId(values.assigneeId);
    setStartDate(values.startDate);
    setStartTime(values.startTime);
    setDueDate(values.dueDate);
    setDueTime(values.dueTime);
    setPickedCategories(shown.categoryIds ?? []);
    setBaseVersion(shown.version);
    setStartedValues(values);
  }, []);

  async function loadLatest() {
    // An upload still running would bring the replaced attachments back.
    if (!task || busy || uploading) return;
    setBusy(true);
    setError(null);
    try {
      // Read now: the reads after the conflict may have failed, and an older
      // copy must never replace the input. The task comes first: the
      // attachments and the project shown come from the workspace, and a change
      // made between the two reads then leaves the version here behind it, so
      // saving is refused as a conflict instead of mixing the two.
      const latest = await api.tasks.get({ id: task.id });
      if (!(await workspace.refresh(true)))
        throw new Error("The workspace could not be refreshed");
      setFetchedTask(latest);
      showTask(latest.task);
      setAddedFiles([]);
      setRemovedIds([]);
      setMoveTo(null);
      setConflict(false);
    } catch {
      setError(
        "最新の内容を取得できませんでした。入力は保持しています。もう一度お試しください。",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (initialized.current) return;
    if (editing && task) {
      showTask(task);
      initialized.current = true;
    } else if (!editing && snapshot && (!params.sourceMessageId || source)) {
      // The whole post becomes the description; the title is written by the user.
      if (source && !savedDraft)
        setDescription(taskDraftFromSource(source).description);
      initialized.current = true;
    }
  }, [
    editing,
    params.sourceMessageId,
    savedDraft,
    showTask,
    snapshot,
    source,
    task,
  ]);

  async function toggleCompleted() {
    if (!task || !workspace.editable || busy || uploading || conflict) return;
    const next: Status = task.status === "done" ? "todo" : "done";
    const input = { id: task.id, version: baseVersion, status: next };
    setBusy(true);
    setError(null);
    try {
      pendingStatus.current = operationFor(
        pendingStatus.current,
        input,
        Crypto.randomUUID,
      );
      const result = await api.tasks.setStatus({
        ...input,
        operationId: pendingStatus.current.id,
      });
      setBaseVersion(result.version);
      setStatus(next);
      // Already saved, so it is not a change to lose; the other fields are.
      setStartedValues((values) => values && { ...values, status: next });
      pendingStatus.current = null;
      await workspace.refresh(true);
      if (!cachedTask) setFetchedTask(await api.tasks.get({ id: task.id }));
    } catch (cause) {
      setError(errorMessage(cause));
      if (
        cause &&
        typeof cause === "object" &&
        "code" in cause &&
        cause.code === "CONFLICT"
      )
        setConflict(true);
      await workspace.refresh(true);
    } finally {
      setBusy(false);
    }
  }
  const canDelete = workspace.editable && !busy && !uploading && !conflict;
  // Read when the confirmation is answered: a save or an upload may have
  // started, or the connection dropped, since it was opened.
  const canDeleteNow = useRef(canDelete);
  canDeleteNow.current = canDelete;
  function confirmRemove() {
    if (!task || !canDelete) return;
    Alert.alert(
      "タスクを削除",
      `「${task.title}」を削除しますか？\nチーム全員の共有データから削除されます。この操作は取り消せません。`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除する",
          style: "destructive",
          onPress: () => void remove(),
        },
      ],
    );
  }
  async function remove() {
    if (!task || !canDeleteNow.current || deleteStarted.current) return;
    deleteStarted.current = true;
    setBusy(true);
    setDeleting(true);
    setDeleteSent(true);
    setError(null);
    try {
      const input = { id: task.id, version: baseVersion };
      pendingDelete.current = operationFor(
        pendingDelete.current,
        input,
        Crypto.randomUUID,
      );
      await api.tasks.delete({
        ...input,
        operationId: pendingDelete.current.id,
      });
    } catch (cause) {
      if (
        cause &&
        typeof cause === "object" &&
        "code" in cause &&
        cause.code === "CONFLICT"
      ) {
        setDeleteSent(false);
        setConflict(true);
        setError(
          "ほかの変更が先に保存されたため、削除していません。最新の内容を確認してください。",
        );
      } else setError(errorMessage(cause));
      await workspace.refresh(true);
      // Only now: another confirmation still open must not run alongside.
      deleteStarted.current = false;
      setDeleting(false);
      setBusy(false);
      return;
    }
    // Close before refreshing: the refreshed workspace no longer has the
    // task, and this screen would look for it again and show an error.
    setLeaving(true);
    releaseHold();
    if (router.canGoBack()) router.back();
    else router.replace("/");
    await workspace.refresh(true);
  }
  async function save() {
    if (
      !snapshot ||
      !project ||
      (params.sourceMessageId && source?.id !== params.sourceMessageId) ||
      !workspace.editable ||
      busy ||
      uploading
    )
      return;
    setError(null);
    const deadline = deadlineFields(task, dueDate, dueTime);
    if (!deadline) {
      setError("期限は有効な日付と日本時間の HH:mm で入力してください");
      return;
    }
    const start = deadlineFields(
      { dueDate: task?.startDate ?? null, dueAt: task?.startAt ?? null },
      startDate,
      startTime,
    );
    if (!start) {
      setError("開始は有効な日付と日本時間の HH:mm で入力してください");
      return;
    }
    const fields = taskCreationSchema.safeParse({
      title,
      description,
      status,
      priority,
      assigneeId,
      startDate: start.dueDate,
      startAt: start.dueAt,
      ...deadline,
      attachmentIds: files.map((file) => file.id),
      recurrence: editing ? undefined : recurrence,
      completionNotificationsEnabled: editing
        ? undefined
        : completionNotificationOverride,
      categoryIds: categoryIdsIn(destination ?? project),
    });
    if (!fields.success) {
      setError(fields.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    setBusy(true);
    try {
      const move = moving && destination ? { projectId: destination.id } : {};
      const operationValue = editing
        ? { ...fields.data, ...move, id: task?.id, version: baseVersion }
        : {
            ...fields.data,
            projectId: project.id,
            sourceMessageId: source?.id,
            draftId: draftRecord?.id,
          };
      pendingSave.current = operationFor(
        pendingSave.current,
        operationValue,
        Crypto.randomUUID,
      );
      if (editing && task) {
        await api.tasks.update({
          ...fields.data,
          ...move,
          id: task.id,
          version: baseVersion,
          operationId: pendingSave.current.id,
        });
      } else {
        await api.tasks.create({
          ...fields.data,
          projectId: project.id,
          sourceMessageId: source?.id,
          // Finishing a draft removes it.
          draftId: draftRecord?.id,
          operationId: pendingSave.current.id,
        });
      }
      pendingSave.current = null;
      await workspace.refresh(true);
      setLeaving(true);
      releaseHold();
      router.back();
    } catch (cause) {
      if (
        cause &&
        typeof cause === "object" &&
        "code" in cause &&
        cause.code === "CONFLICT"
      ) {
        setConflict(true);
        setError(
          editing
            ? "ほかの変更が先に保存されました。入力は保持しています。最新の内容を確認してください。"
            : "この投稿は既にタスク化された可能性があります。チャットに戻って確認してください。",
        );
        await workspace.refresh(true);
        if (editing && !cachedTask) {
          try {
            setFetchedTask(await api.tasks.get({ id: params.id }));
          } catch {
            setError(
              "最新のタスクを取得できませんでした。入力は保持しています。",
            );
          }
        }
      } else {
        setError(errorMessage(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  // A sync can drop the task before the delete's own answer arrives.
  if (goneAfterDelete)
    return (
      <SafeAreaView style={styles.center}>
        {deleting ? (
          <>
            <ActivityIndicator color={colors.foreground} />
            <Text style={styles.note}>タスクを削除しています</Text>
          </>
        ) : (
          <>
            <Text style={styles.note}>
              タスクが見つかりません。削除が済んだか、開く権限がなくなった可能性があります。
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setLeaving(true);
                releaseHold();
                if (router.canGoBack()) router.back();
                else router.replace("/");
              }}
            >
              <Text style={styles.link}>戻る</Text>
            </Pressable>
          </>
        )}
      </SafeAreaView>
    );

  if (
    (!snapshot && (workspace.loading || workspace.sessionPending)) ||
    (editing && !task && !error && (workspace.editable || workspace.loading))
  )
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.foreground} />
        <Text style={styles.note}>タスクを読み込んでいます</Text>
      </SafeAreaView>
    );

  if (
    !snapshot ||
    !project ||
    (editing && !task) ||
    (params.sourceMessageId && !source && Boolean(error))
  )
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.error}>
          タスクを開けませんでした。権限か接続を確認してください。
        </Text>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>戻る</Text>
        </Pressable>
      </SafeAreaView>
    );

  const members = snapshot.people.filter(
    (person) => person.projectId === (destination ?? project).id,
  );
  // Opening a draft replaces this form, so a form made from a chat post would
  // lose its link to the post; the list is only offered without one.
  // Drafts are read from the server, so not while offline or read-only.
  const draftsOffered =
    !editing && !params.sourceMessageId && workspace.editable;
  return (
    <SafeAreaView style={styles.page} edges={safeEdges}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {editing ? "タスクを編集" : "タスクを作成"}
        </Text>
        {!draftsOffered ? (
          <View style={{ width: 35 }} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="タスクの下書きを開く"
            onPress={() => setDraftsOpen(true)}
          >
            <Text style={styles.link}>下書き</Text>
          </Pressable>
        )}
      </View>
      {draftsOffered && (
        <TaskDraftList
          visible={draftsOpen}
          projects={snapshot.projects}
          editable={workspace.editable}
          uploading={uploading}
          saving={busy}
          currentDraftId={draftRecord?.id}
          onClose={() => setDraftsOpen(false)}
          onOpen={(next) => {
            setDraftsOpen(false);
            // Leaving this form asks first when it holds unsaved input.
            router.replace({
              pathname: "/task/[id]",
              // The view's context stays; the draft's own values win over it.
              params: {
                id: "new",
                draftId: next.id,
                ...(params.projectId ? { projectId: params.projectId } : {}),
                ...(params.projectIds ? { projectIds: params.projectIds } : {}),
                ...(params.dueDate ? { dueDate: params.dueDate } : {}),
                ...(params.priority ? { priority: params.priority } : {}),
                ...(params.assigneeId ? { assigneeId: params.assigneeId } : {}),
              },
            });
          }}
        />
      )}
      <ScrollView
        ref={form}
        innerViewRef={formContent}
        keyboardShouldPersistTaps={addingCategory ? "handled" : "never"}
        contentContainerStyle={[styles.form, ipadContentWidth(720)]}
      >
        {editing ? (
          <>
            <Text style={styles.label}>プロジェクト</Text>
            <View style={styles.options}>
              {snapshot.projects.map((item) => {
                const selected = item.id === (destination ?? project).id;
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name}に移動`}
                    accessibilityState={{ selected }}
                    disabled={!workspace.editable || busy || uploading}
                    onPress={() => {
                      if (selected) return;
                      setMoveTo(item.id === project.id ? null : item.id);
                      // The assignee stays only if they are in the new project too.
                      if (
                        assigneeId &&
                        !snapshot.people.some(
                          (person) =>
                            person.projectId === item.id &&
                            person.id === assigneeId,
                        )
                      )
                        setAssigneeId(null);
                    }}
                    style={[styles.option, selected && styles.selected]}
                  >
                    <Text
                      style={selected ? styles.selectedText : styles.optionText}
                    >
                      {item.emoji ? `${item.emoji} ` : ""}
                      {item.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {moving && destination && (
              <Text style={styles.note} testID="task-move-note">
                保存すると「{destination.name}
                」に移動し、そのメンバーに共有されます。添付ファイルも一緒に移ります。
                {task?.sourceMessageId
                  ? "元のチャットの投稿とのリンクは外れます。"
                  : ""}
                {task?.recurringTaskId
                  ? "定期タスクとのつながりは外れ、このタスクだけが移ります。"
                  : ""}
              </Text>
            )}
          </>
        ) : source || params.sourceMessageId ? (
          <Text style={styles.project}>{project.name}</Text>
        ) : (
          <>
            <Text style={styles.label}>プロジェクト</Text>
            <View style={styles.options}>
              {choices.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.name}を選択`}
                  accessibilityState={{
                    selected: item.id === project.id,
                    disabled: files.length > 0,
                  }}
                  disabled={
                    !workspace.editable || busy || uploading || files.length > 0
                  }
                  onPress={() => {
                    if (item.id === project.id) return;
                    setChosenProjectId(item.id);
                    setAssigneeId(null);
                    setCompletionNotificationOverride(undefined);
                  }}
                  style={[
                    styles.option,
                    item.id === project.id && styles.selected,
                    files.length > 0 &&
                      item.id !== project.id &&
                      styles.disabled,
                  ]}
                >
                  <Text
                    style={
                      item.id === project.id
                        ? styles.selectedText
                        : styles.optionText
                    }
                  >
                    {item.emoji ? `${item.emoji} ` : ""}
                    {item.name}
                  </Text>
                </Pressable>
              ))}
            </View>
            {files.length > 0 && (
              <Text style={styles.note}>
                添付ファイルがあるため、プロジェクトは変更できません。
              </Text>
            )}
          </>
        )}
        {editing && task && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              task.status === "done"
                ? "完了済み · 未着手に戻す"
                : "このタスクを完了する"
            }
            disabled={!workspace.editable || busy || uploading || conflict}
            onPress={() => void toggleCompleted()}
            style={[styles.conflictButton, { backgroundColor: colors.mint }]}
          >
            <Text style={styles.link}>
              {task.status === "done"
                ? "✓ 完了済み · 未着手に戻す"
                : "✓ このタスクを完了する"}
            </Text>
          </Pressable>
        )}
        {source && (
          <Text style={styles.note}>
            チャットの投稿から作成します。投稿とのリンクを保存します。
          </Text>
        )}
        {params.sourceMessageId && !source && (
          <Text style={styles.note}>元の投稿を読み込んでいます…</Text>
        )}
        {conflict && (
          <Pressable
            accessibilityRole="button"
            disabled={editing && (busy || uploading)}
            onPress={() => {
              if (editing) void loadLatest();
              else router.back();
            }}
            style={[
              styles.conflictButton,
              editing && (busy || uploading) && styles.disabled,
            ]}
          >
            <Text style={styles.link}>
              {editing ? "最新の内容を読み込む" : "チャットに戻る"}
            </Text>
          </Pressable>
        )}
        <Text style={styles.label}>タイトル</Text>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          maxLength={200}
          editable={workspace.editable && !busy}
          placeholder="やることを入力"
        />
        <Text style={styles.label}>説明</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={description}
          onChangeText={setDescription}
          maxLength={10000}
          editable={workspace.editable && !busy}
          multiline
          textAlignVertical="top"
          placeholder="補足やメモ"
        />
        <View style={styles.categories}>
          <TaskCategoryField
            projectId={(destination ?? project).id}
            picked={pickedCategories}
            onPick={setPickedCategories}
            disabled={!workspace.editable || busy}
            adding={addingCategory}
            onAdding={setAddingCategory}
          />
        </View>
        <Text style={styles.label}>ステータス</Text>
        <View style={styles.options}>
          {(["todo", "in_progress", "done"] as const).map((item) => (
            <Pressable
              key={item}
              disabled={!workspace.editable || busy}
              onPress={() => setStatus(item)}
              style={[styles.option, status === item && styles.selected]}
            >
              <Text
                style={
                  status === item ? styles.selectedText : styles.optionText
                }
              >
                {STATUS_LABELS[item]}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.label}>優先度</Text>
        <View style={styles.options}>
          {(["none", "low", "medium", "high", "urgent"] as const).map(
            (item) => (
              <Pressable
                key={item}
                disabled={!workspace.editable || busy}
                onPress={() => setPriority(item)}
                style={[styles.option, priority === item && styles.selected]}
              >
                <Text
                  style={
                    priority === item ? styles.selectedText : styles.optionText
                  }
                >
                  {PRIORITY_LABELS[item]}
                </Text>
              </Pressable>
            ),
          )}
        </View>
        <Text style={styles.label}>開始（日付）</Text>
        <DateField
          value={startDate}
          label="開始の日付を選択"
          onChange={(date) => {
            setStartDate(date);
            if (!date) setStartTime("");
          }}
          disabled={!workspace.editable || busy}
        />
        <Text style={styles.label}>開始の時刻（日本時間・任意）</Text>
        <TimeField
          label="開始の時刻"
          value={startTime}
          onChange={setStartTime}
          disabled={!workspace.editable || busy || !startDate}
        />
        <Text style={styles.label}>期限（日付）</Text>
        <DateField
          value={dueDate}
          onChange={(date) => {
            setDueDate(date);
            if (!date) setDueTime("");
          }}
          disabled={!workspace.editable || busy}
        />
        <Text style={styles.label}>時刻（日本時間・任意）</Text>
        <TimeField
          label="期限の時刻"
          value={dueTime}
          onChange={setDueTime}
          disabled={!workspace.editable || busy || !dueDate}
        />
        <Text style={styles.note}>
          時刻を空欄にすると日付のみの期限になります。
        </Text>
        {!editing && (
          <RecurrenceFields
            value={recurrence}
            onChange={setRecurrence}
            anchor={
              deadlineFields(task, dueDate, dueTime) ?? {
                dueDate: null,
                dueAt: null,
              }
            }
            disabled={!workspace.editable || busy}
          />
        )}
        {task?.recurringTaskId && (
          <Text style={styles.note}>
            定期タスクの1回分です。編集はこのタスクだけに反映されます。今後の自動追加は設定の「定期タスクの管理」から編集・停止・再開できます。
          </Text>
        )}
        {task ? (
          <CompletionNotificationSetting
            target={{ taskId: task.id }}
            disabled={busy}
          />
        ) : (
          <View>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel="タスクの完了を通知する"
              accessibilityState={{
                checked:
                  completionNotificationOverride ??
                  project.completionNotificationsEnabled ??
                  false,
              }}
              disabled={!workspace.editable || busy}
              onPress={() =>
                setCompletionNotificationOverride(
                  !(
                    completionNotificationOverride ??
                    project.completionNotificationsEnabled ??
                    false
                  ),
                )
              }
            >
              <Text style={styles.label}>
                {(completionNotificationOverride ??
                project.completionNotificationsEnabled ??
                false)
                  ? "☑"
                  : "☐"}{" "}
                タスクの完了を通知する
              </Text>
            </Pressable>
            <Text style={styles.note}>
              自分用の設定です。他のメンバーが完了したときに通知します。初期値はプロジェクトの通知設定を使います。
            </Text>
          </View>
        )}
        <Text style={styles.label}>担当者</Text>
        <View style={styles.options}>
          <Pressable
            disabled={!workspace.editable || busy}
            onPress={() => setAssigneeId(null)}
            style={[styles.option, assigneeId === null && styles.selected]}
          >
            <Text
              style={
                assigneeId === null ? styles.selectedText : styles.optionText
              }
            >
              未設定
            </Text>
          </Pressable>
          {members.map((person) => (
            <Pressable
              key={person.id}
              disabled={!workspace.editable || busy}
              onPress={() => setAssigneeId(person.id)}
              style={[
                styles.option,
                assigneeId === person.id && styles.selected,
              ]}
            >
              <Text
                style={
                  assigneeId === person.id
                    ? styles.selectedText
                    : styles.optionText
                }
              >
                {person.name}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.label}>添付ファイル</Text>
        <AttachmentField
          projectId={project.id}
          files={files}
          onChange={(next) => {
            setRemovedIds(
              baseFiles
                .filter((file) => !next.some((item) => item.id === file.id))
                .map((file) => file.id),
            );
            setAddedFiles(
              next.filter(
                (file) => !baseFiles.some((base) => base.id === file.id),
              ),
            );
          }}
          lockedIds={editing ? [] : sourceAttachmentIds}
          disabled={
            !workspace.editable ||
            busy ||
            Boolean(params.sourceMessageId && !source)
          }
          onBusy={setUploading}
        />
        <Text style={styles.note}>
          タスクの添付は完了後7日間保存します。チャットから引き継いだファイルもタスク側で保持します。
        </Text>
        {editing && task && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="このタスクを削除"
            accessibilityState={{ disabled: !canDelete }}
            testID="task-delete"
            disabled={!canDelete}
            onPress={confirmRemove}
            style={[styles.deleteButton, !canDelete && styles.disabled]}
          >
            <Text style={styles.deleteText}>
              {deleting ? "削除中…" : "タスクを削除"}
            </Text>
          </Pressable>
        )}
        {error && <Text style={styles.error}>{error}</Text>}
      </ScrollView>
      {/* The save button stays at the bottom, in reach without scrolling. */}
      <View style={styles.footer}>
        <View style={ipadContentWidth(720)}>
          <Pressable
            accessibilityRole="button"
            disabled={
              !workspace.editable ||
              busy ||
              uploading ||
              conflict ||
              Boolean(params.sourceMessageId && !source)
            }
            onPress={() => void save()}
            style={[
              styles.save,
              (!workspace.editable ||
                busy ||
                uploading ||
                conflict ||
                (params.sourceMessageId && !source)) &&
                styles.disabled,
            ]}
          >
            <Text style={styles.saveText}>
              {busy && !savingDraft && !deleting ? "保存中…" : "保存する"}
            </Text>
          </Pressable>
          {!editing && (
            <Pressable
              accessibilityRole="button"
              testID="task-save-draft"
              disabled={!workspace.editable || busy || uploading}
              onPress={() =>
                void saveAsDraft().then((saved) => {
                  if (!saved) return;
                  setLeaving(true);
                  releaseHold();
                  router.back();
                  if (saved === "separate") noticeSeparateDraft();
                })
              }
              style={[
                styles.draftButton,
                (!workspace.editable || busy || uploading) && styles.disabled,
              ]}
            >
              <Text style={styles.link}>
                {savingDraft
                  ? "下書きを保存中…"
                  : draftRecord
                    ? "下書きを更新して閉じる"
                    : "下書きに保存して閉じる"}
              </Text>
            </Pressable>
          )}
          {!editing && (files.length > 0 || !!params.sourceMessageId) && (
            <Text style={styles.note}>
              {[
                files.length > 0 && "添付ファイル",
                params.sourceMessageId && "チャットの投稿とのリンク",
              ]
                .filter(Boolean)
                .join("と")}
              は下書きに保存されません。
            </Text>
          )}
          {!workspace.editable && (
            <Text style={styles.note}>
              オフラインや接続エラーの間は閲覧のみです。
            </Text>
          )}
        </View>
      </View>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    center: {
      flex: 1,
      justifyContent: "center",
      alignItems: "center",
      padding: 24,
      backgroundColor: colors.background,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      padding: 18,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    heading: { color: colors.foreground, fontSize: 16, fontWeight: "700" },
    link: { color: colors.primary, fontSize: 14, fontWeight: "700" },
    form: { padding: 20, paddingBottom: 50 },
    project: {
      color: colors.primary,
      fontSize: 12,
      fontWeight: "700",
      marginBottom: 12,
    },
    label: {
      color: colors.foreground,
      fontSize: 13,
      fontWeight: "700",
      marginTop: 18,
      marginBottom: 7,
    },
    input: {
      color: colors.foreground,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 12,
      minHeight: 45,
      fontSize: 15,
    },
    multiline: { height: 105 },
    categories: { marginTop: 18 },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
    option: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      borderRadius: 18,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    selected: { backgroundColor: colors.primary, borderColor: colors.primary },
    optionText: { color: colors.foreground, fontSize: 12 },
    selectedText: {
      color: colors.primaryForeground,
      fontSize: 12,
      fontWeight: "700",
    },
    note: {
      color: colors.mutedForeground,
      fontSize: 12,
      lineHeight: 19,
      marginTop: 10,
    },
    error: { color: colors.destructive, marginTop: 16, fontSize: 13 },
    conflictButton: {
      padding: 12,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 8,
      backgroundColor: colors.secondary,
    },
    deleteButton: {
      alignItems: "center",
      marginTop: 28,
      padding: 13,
      borderWidth: 1,
      borderColor: colors.destructive,
      borderRadius: 14,
    },
    deleteText: { color: colors.destructive, fontSize: 14, fontWeight: "700" },
    footer: {
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 12,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      backgroundColor: colors.background,
    },
    save: {
      backgroundColor: colors.primary,
      borderRadius: 14,
      alignItems: "center",
      padding: 15,
    },
    saveText: {
      color: colors.primaryForeground,
      fontSize: 14,
      fontWeight: "700",
    },
    disabled: { opacity: 0.45 },
    draftButton: {
      alignItems: "center",
      padding: 12,
      marginTop: 8,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
  });
