import {
  PRIORITY_LABELS,
  type Priority,
  STATUS_LABELS,
  type Status,
  taskFieldsSchema,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api, errorMessage } from "../../lib/api";
import {
  deadlineFields,
  deadlineInput,
  deadlineTimeInput,
} from "../../lib/deadline-input";
import { operationFor, type PendingOperation } from "../../lib/operation";
import { useWorkspace } from "../../lib/workspace";

const ink = "#26352e";
const border = "#e7e7e1";

type RouteParams = {
  id: string;
  projectId?: string;
  sourceMessageId?: string;
};

export default function TaskEditorRoute() {
  const params = useLocalSearchParams<RouteParams>();
  const { userId } = useWorkspace();
  return (
    <TaskEditor
      key={`${userId ?? "anonymous"}:${params.id}:${params.sourceMessageId ?? ""}`}
      params={params}
    />
  );
}

function TaskEditor({ params }: { params: RouteParams }) {
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  const editing = params.id !== "new";
  const task = snapshot?.tasks.find((item) => item.id === params.id);
  const source = snapshot?.messages.find(
    (m) => m.id === params.sourceMessageId,
  );
  const projectId = task?.projectId ?? source?.projectId ?? params.projectId;
  const project = snapshot?.projects.find((item) => item.id === projectId);
  const sourceAttachmentIds =
    snapshot?.attachments
      .filter((a) => a.targetType === "message" && a.targetId === source?.id)
      .map((a) => a.id) ?? [];
  const [title, setTitle] = useState(
    task?.title ?? (source ? source.body.split("\n")[0].slice(0, 200) : ""),
  );
  const [description, setDescription] = useState(
    task?.description ?? source?.body ?? "",
  );
  const [status, setStatus] = useState<Status>(task?.status ?? "todo");
  const [priority, setPriority] = useState<Priority>(task?.priority ?? "none");
  const [assigneeId, setAssigneeId] = useState(task?.assigneeId ?? null);
  const initialDueDate = deadlineInput(task);
  const [dueDate, setDueDate] = useState(initialDueDate);
  const [dueTime, setDueTime] = useState(deadlineTimeInput(task));
  const [baseVersion, setBaseVersion] = useState(task?.version ?? 0);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingSave = useRef<PendingOperation | null>(null);
  const initialized = useRef(Boolean(task || (!editing && snapshot)));

  function loadLatest() {
    if (!task) return;
    setTitle(task.title);
    setDescription(task.description);
    setStatus(task.status);
    setPriority(task.priority);
    setAssigneeId(task.assigneeId);
    setDueDate(deadlineInput(task));
    setDueTime(deadlineTimeInput(task));
    setBaseVersion(task.version);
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
      setDueDate(deadlineInput(task));
      setDueTime(deadlineTimeInput(task));
      setBaseVersion(task.version);
      initialized.current = true;
    } else if (!editing && snapshot) {
      if (source) {
        setTitle(source.body.split("\n")[0].slice(0, 200));
        setDescription(source.body);
      }
      initialized.current = true;
    }
  }, [editing, snapshot, source, task]);

  async function save() {
    if (!snapshot || !project || !workspace.editable || busy) return;
    setError(null);
    const deadline = deadlineFields(task, dueDate, dueTime);
    if (!deadline) {
      setError("期限は有効な日付と日本時間の HH:mm で入力してください");
      return;
    }
    const fields = taskFieldsSchema.safeParse({
      title,
      description,
      status,
      priority,
      assigneeId,
      ...deadline,
      attachmentIds: editing
        ? snapshot.attachments
            .filter((a) => a.targetType === "task" && a.targetId === task?.id)
            .map((a) => a.id)
        : sourceAttachmentIds,
    });
    if (!fields.success) {
      setError(fields.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    setBusy(true);
    try {
      const operationValue = editing
        ? { ...fields.data, id: task?.id, version: baseVersion }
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
      } else {
        setError(errorMessage(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  if (!snapshot && (workspace.loading || workspace.sessionPending))
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={ink} />
        <Text style={styles.note}>タスクを読み込んでいます</Text>
      </SafeAreaView>
    );

  if (!snapshot || !project || (editing && !task))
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
    (person) => person.projectId === project.id,
  );
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {editing ? "タスクを編集" : "タスクを作成"}
        </Text>
        <View style={{ width: 35 }} />
      </View>
      <ScrollView contentContainerStyle={styles.form}>
        <Text style={styles.project}>{project.name}</Text>
        {source && (
          <Text style={styles.note}>
            チャットの投稿から作成します。投稿とのリンクを保存します。
          </Text>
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
        <Text style={styles.label}>期限（日付）</Text>
        <TextInput
          style={styles.input}
          value={dueDate}
          onChangeText={setDueDate}
          editable={workspace.editable}
          keyboardType="numbers-and-punctuation"
          placeholder="YYYY-MM-DD"
          maxLength={10}
        />
        <Text style={styles.label}>時刻（日本時間・任意）</Text>
        <TextInput
          style={styles.input}
          value={dueTime}
          onChangeText={setDueTime}
          editable={workspace.editable}
          keyboardType="numbers-and-punctuation"
          placeholder="HH:mm"
          maxLength={5}
        />
        <Text style={styles.note}>
          時刻を空欄にすると日付のみの期限になります。
        </Text>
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
        {error && <Text style={styles.error}>{error}</Text>}
        <Pressable
          accessibilityRole="button"
          disabled={!workspace.editable || busy || conflict}
          onPress={() => void save()}
          style={[
            styles.save,
            (!workspace.editable || busy || conflict) && styles.disabled,
          ]}
        >
          <Text style={styles.saveText}>{busy ? "保存中…" : "保存する"}</Text>
        </Pressable>
        {!workspace.editable && (
          <Text style={styles.note}>
            オフラインや接続エラーの間は閲覧のみです。
          </Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#fafaf8" },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    backgroundColor: "#fafaf8",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 18,
    borderBottomWidth: 1,
    borderBottomColor: border,
  },
  heading: { color: ink, fontSize: 16, fontWeight: "700" },
  link: { color: "#345c45", fontSize: 14, fontWeight: "700" },
  form: { padding: 20, paddingBottom: 50 },
  project: {
    color: "#62866b",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 12,
  },
  label: {
    color: ink,
    fontSize: 13,
    fontWeight: "700",
    marginTop: 18,
    marginBottom: 7,
  },
  input: {
    color: ink,
    backgroundColor: "white",
    borderWidth: 1,
    borderColor: border,
    borderRadius: 9,
    padding: 12,
    minHeight: 45,
    fontSize: 15,
  },
  multiline: { height: 105 },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  option: {
    borderWidth: 1,
    borderColor: border,
    backgroundColor: "white",
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  selected: { backgroundColor: ink, borderColor: ink },
  optionText: { color: ink, fontSize: 12 },
  selectedText: { color: "white", fontSize: 12, fontWeight: "700" },
  note: { color: "#6d776f", fontSize: 12, lineHeight: 19, marginTop: 10 },
  error: { color: "#a33a38", marginTop: 16, fontSize: 13 },
  conflictButton: {
    padding: 12,
    borderWidth: 1,
    borderColor: "#d3dfa6",
    borderRadius: 8,
    backgroundColor: "#f1f5e5",
  },
  save: {
    backgroundColor: ink,
    borderRadius: 10,
    alignItems: "center",
    padding: 15,
    marginTop: 30,
  },
  saveText: { color: "white", fontSize: 14, fontWeight: "700" },
  disabled: { opacity: 0.45 },
});
