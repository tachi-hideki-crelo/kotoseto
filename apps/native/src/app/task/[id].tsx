import {
  type Attachment,
  idSchema,
  PRIORITY_LABELS,
  type Priority,
  prioritySchema,
  type RecurrenceRule,
  STATUS_LABELS,
  type Status,
  type Task,
  taskCreationSchema,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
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
import { TimeField } from "../../components/TimeField";
import { api, errorMessage } from "../../lib/api";
import type { UploadedFile } from "../../lib/attachments";
import { validCalendarDate } from "../../lib/calendar-route";
import {
  deadlineFields,
  deadlineInput,
  deadlineTimeInput,
} from "../../lib/deadline-input";
import { ipadContentWidth } from "../../lib/ipad-layout";
import {
  useKeyboardSafeEdges,
  useRevealFocusedInput,
} from "../../lib/keyboard-safe-area";
import { operationFor, type PendingOperation } from "../../lib/operation";
import { editorProjectId, projectChoices } from "../../lib/task-project";
import {
  type FetchedMessage,
  taskDraftFromSource,
  taskSource,
} from "../../lib/task-source";
import { type AppColors, useThemedStyles } from "../../lib/theme";
import { useWorkspace } from "../../lib/workspace";

type RouteParams = {
  id: string;
  projectId?: string;
  projectIds?: string;
  sourceMessageId?: string;
  dueDate?: string;
  assigneeId?: string;
  priority?: string;
};

export default function TaskEditorRoute() {
  const params = useLocalSearchParams<RouteParams>();
  const { userId } = useWorkspace();
  return (
    <TaskEditor
      key={`${userId ?? "anonymous"}:${params.id}:${params.sourceMessageId ?? ""}:${params.projectId ?? ""}:${params.projectIds ?? ""}:${params.dueDate ?? ""}`}
      params={params}
    />
  );
}

function TaskEditor({ params }: { params: RouteParams }) {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  const editing = params.id !== "new";
  const [completionNotificationOverride, setCompletionNotificationOverride] =
    useState<boolean | undefined>();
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
  const [chosenProjectId, setChosenProjectId] = useState(params.projectId);
  const choices = projectChoices(snapshot?.projects ?? [], params.projectIds);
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
  const draft = taskDraftFromSource(source);
  const [title, setTitle] = useState(task?.title ?? draft.title);
  const [description, setDescription] = useState(
    task?.description ?? draft.description,
  );
  const [status, setStatus] = useState<Status>(task?.status ?? "todo");
  const requestedPriority = prioritySchema.safeParse(params.priority);
  const initialPriority: Priority =
    !editing && requestedPriority.success ? requestedPriority.data : "none";
  const initialAssigneeId =
    !editing && idSchema.safeParse(params.assigneeId).success
      ? (params.assigneeId ?? null)
      : null;
  const [priority, setPriority] = useState<Priority>(
    task?.priority ?? initialPriority,
  );
  const [assigneeId, setAssigneeId] = useState(
    task?.assigneeId ?? initialAssigneeId,
  );
  const initialDueDate =
    deadlineInput(task) ||
    (!editing && validCalendarDate(params.dueDate ?? "")
      ? (params.dueDate ?? "")
      : "");
  const [dueDate, setDueDate] = useState(initialDueDate);
  const [dueTime, setDueTime] = useState(deadlineTimeInput(task));
  const [startDate, setStartDate] = useState(
    deadlineInput({
      dueDate: task?.startDate ?? null,
      dueAt: task?.startAt ?? null,
    }),
  );
  const [startTime, setStartTime] = useState(
    deadlineTimeInput({
      dueDate: task?.startDate ?? null,
      dueAt: task?.startAt ?? null,
    }),
  );
  const [baseVersion, setBaseVersion] = useState(task?.version ?? 0);
  const [recurrence, setRecurrence] = useState<RecurrenceRule | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingSave = useRef<PendingOperation | null>(null);
  const pendingStatus = useRef<PendingOperation | null>(null);
  const form = useRef<ScrollView>(null);
  const safeEdges = useKeyboardSafeEdges();
  const formContent = useRevealFocusedInput(form);
  const initialized = useRef(
    Boolean(
      task || (!editing && snapshot && (!params.sourceMessageId || source)),
    ),
  );
  // Leaving a new task with input asks first: the back button, the swipe
  // and the Android back key all go through this. A finished save skips it.
  const navigation = useNavigation();
  const leaving = useRef(false);
  // A file still uploading counts as input: it is not in addedFiles until done.
  const unsavedNewTask =
    !editing &&
    (uploading ||
      title !== draft.title ||
      description !== draft.description ||
      status !== "todo" ||
      priority !== initialPriority ||
      assigneeId !== initialAssigneeId ||
      dueDate !== initialDueDate ||
      dueTime !== "" ||
      startDate !== "" ||
      startTime !== "" ||
      recurrence !== null ||
      completionNotificationOverride !== undefined ||
      addedFiles.length > 0 ||
      removedIds.length > 0 ||
      chosenProjectId !== params.projectId);
  usePreventRemove(unsavedNewTask, ({ data }) => {
    if (leaving.current) {
      navigation.dispatch(data.action);
      return;
    }
    Alert.alert(
      "未保存の変更",
      "入力した内容を保存せずにタスクの作成をやめますか？",
      [
        { text: "編集を続ける", style: "cancel" },
        {
          text: "保存せずに閉じる",
          style: "destructive",
          onPress: () => navigation.dispatch(data.action),
        },
      ],
    );
  });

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

  function loadLatest() {
    if (!task) return;
    setTitle(task.title);
    setDescription(task.description);
    setStatus(task.status);
    setPriority(task.priority);
    setAssigneeId(task.assigneeId);
    setStartDate(
      deadlineInput({
        dueDate: task.startDate ?? null,
        dueAt: task.startAt ?? null,
      }),
    );
    setStartTime(
      deadlineTimeInput({
        dueDate: task.startDate ?? null,
        dueAt: task.startAt ?? null,
      }),
    );
    setDueDate(deadlineInput(task));
    setDueTime(deadlineTimeInput(task));
    setBaseVersion(task.version);
    setAddedFiles([]);
    setRemovedIds([]);
    setMoveTo(null);
    setConflict(false);
    setError(null);
  }

  useEffect(() => {
    if (initialized.current) return;
    if (editing && task) {
      setTitle(task.title);
      setDescription(task.description);
      setStatus(task.status);
      setPriority(task.priority);
      setAssigneeId(task.assigneeId);
      setStartDate(
        deadlineInput({
          dueDate: task.startDate ?? null,
          dueAt: task.startAt ?? null,
        }),
      );
      setStartTime(
        deadlineTimeInput({
          dueDate: task.startDate ?? null,
          dueAt: task.startAt ?? null,
        }),
      );
      setDueDate(deadlineInput(task));
      setDueTime(deadlineTimeInput(task));
      setBaseVersion(task.version);
      initialized.current = true;
    } else if (!editing && snapshot && (!params.sourceMessageId || source)) {
      // The whole post becomes the description; the title is written by the user.
      if (source) setDescription(taskDraftFromSource(source).description);
      initialized.current = true;
    }
  }, [editing, params.sourceMessageId, snapshot, source, task]);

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
          operationId: pendingSave.current.id,
        });
      }
      pendingSave.current = null;
      await workspace.refresh(true);
      leaving.current = true;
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
              "最新のタスクを取得できませんでした。再度開いてください。",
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
  return (
    <SafeAreaView style={styles.page} edges={safeEdges}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {editing ? "タスクを編集" : "タスクを作成"}
        </Text>
        <View style={{ width: 35 }} />
      </View>
      <ScrollView
        ref={form}
        innerViewRef={formContent}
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
            onPress={editing ? loadLatest : () => router.back()}
            style={styles.conflictButton}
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
          editable={workspace.editable}
          placeholder="やることを入力"
        />
        <Text style={styles.label}>説明</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={description}
          onChangeText={setDescription}
          maxLength={10000}
          editable={workspace.editable}
          multiline
          textAlignVertical="top"
          placeholder="補足やメモ"
        />
        <Text style={styles.label}>ステータス</Text>
        <View style={styles.options}>
          {(["todo", "in_progress", "done"] as const).map((item) => (
            <Pressable
              key={item}
              disabled={!workspace.editable}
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
                disabled={!workspace.editable}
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
            disabled={!workspace.editable}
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
              disabled={!workspace.editable}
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
            <Text style={styles.saveText}>{busy ? "保存中…" : "保存する"}</Text>
          </Pressable>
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
  });
