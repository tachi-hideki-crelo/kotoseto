import {
  categoriesInProject,
  PRIORITY_LABELS,
  type Priority,
  type RecurringTask,
  recurrenceDates,
  recurrenceLabel,
  recurringTaskEditSchema,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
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
import { ConfirmActionSheet } from "../components/ConfirmActionSheet";
import { ModalSheet } from "../components/ModalSheet";
import { TaskCategoryField } from "../components/TaskCategoryField";
import { api, errorMessage, isUnauthorized } from "../lib/api";
import { ipadContentWidth } from "../lib/ipad-layout";
import { operationFor, type PendingOperation } from "../lib/operation";
import { pickedKey } from "../lib/task-edit-values";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

export default function RecurringTasksRoute() {
  const workspace = useWorkspace();
  const { styles } = useThemedStyles(createStyles);
  const [projectId, setProjectId] = useState("");
  const projects = workspace.data?.projects ?? [];
  const scope = projects.some((p) => p.id === projectId) ? projectId : "";
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.title}>定期タスクの管理</Text>
      </View>
      <ScrollView
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
        // The sheet to edit one is inside: with the keyboard up, this would
        // take the first tap there only to close the keyboard.
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.hint}>
          初回はすぐに作成し、2回目以降は期限の指定日数前に自動追加します。停止しても作成済みのタスクは残ります。再開時は期限が過ぎた回を飛ばします。
        </Text>
        <Text style={styles.label}>プロジェクト</Text>
        <View style={styles.projects}>
          {[{ id: "", name: "すべて", emoji: null }, ...projects].map(
            (project) => (
              <Pressable
                key={project.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: scope === project.id }}
                onPress={() => setProjectId(project.id)}
                style={[
                  styles.chip,
                  scope === project.id && styles.selectedChip,
                ]}
              >
                <Text style={styles.text}>
                  {project.emoji} {project.name}
                </Text>
              </Pressable>
            ),
          )}
        </View>
        {!workspace.data ? (
          <Text style={styles.hint}>
            {workspace.authInvalid
              ? "ログインし直してください。"
              : (workspace.error ?? "読み込み中…")}
          </Text>
        ) : (
          <RecurringList
            key={`${workspace.userId}:${scope}:${projects
              .map((p) => p.id)
              .sort()
              .join(",")}`}
            projectId={scope}
          />
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function RecurringList({ projectId }: { projectId: string }) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [tasks, setTasks] = useState<RecurringTask[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<RecurringTask | null>(null);
  const [revision, setRevision] = useState(0);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RecurringTask | null>(null);
  const request = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const pending = useRef<PendingOperation | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision explicitly reloads the list after a write or retry.
  useEffect(() => {
    request.current?.abort();
    if (!workspace.editable) {
      setTasks([]);
      setCursor(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setTasks([]);
    setCursor(null);
    setLoading(true);
    setError(null);
    setMoreError(null);
    void api.recurringTasks
      .list(projectId ? { projectId } : {}, { signal: controller.signal })
      .then((page) => {
        if (!controller.signal.aborted) {
          setTasks(page.tasks);
          setCursor(page.nextCursor);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [projectId, revision, workspace.editable]);
  async function more() {
    if (!cursor || loading || lock.current || !workspace.editable) return;
    lock.current = true;
    setLoading(true);
    setError(null);
    setMoreError(null);
    const controller = new AbortController();
    request.current = controller;
    try {
      const page = await api.recurringTasks.list(
        { ...(projectId ? { projectId } : {}), cursor },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted && mounted.current) {
        setTasks((current) =>
          Array.from(
            new Map(
              [...current, ...page.tasks].map((task) => [task.id, task]),
            ).values(),
          ),
        );
        setCursor(page.nextCursor);
      }
    } catch (cause) {
      if (!controller.signal.aborted && mounted.current) {
        const accessLost =
          isUnauthorized(cause) ||
          (cause !== null &&
            typeof cause === "object" &&
            (("status" in cause && [403, 404].includes(Number(cause.status))) ||
              ("code" in cause &&
                ["FORBIDDEN", "NOT_FOUND"].includes(String(cause.code)))));
        if (accessLost) {
          setError(errorMessage(cause));
          setTasks([]);
          setCursor(null);
          void workspace.refresh(true);
        } else {
          setMoreError(errorMessage(cause));
        }
      }
    } finally {
      lock.current = false;
      if (!controller.signal.aborted && mounted.current) setLoading(false);
    }
  }
  async function toggle(task: RecurringTask) {
    if (!workspace.editable || lock.current || loading) return;
    lock.current = true;
    setBusy(task.id);
    setError(null);
    setNotice(null);
    const input = {
      id: task.id,
      version: task.version,
      active: !(task.active && task.canRun),
    };
    pending.current = operationFor(pending.current, input, Crypto.randomUUID);
    try {
      await api.recurringTasks.setActive({
        ...input,
        operationId: pending.current.id,
      });
      if (!mounted.current) return;
      pending.current = null;
      setNotice(
        input.active ? "自動追加を再開しました" : "自動追加を停止しました",
      );
      setRevision((current) => current + 1);
      const refreshed = await workspace.refresh(true);
      if (!refreshed && mounted.current)
        setNotice(
          "設定は保存しました。タスクの再読み込みはホームから再試行してください。",
        );
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(null);
    }
  }
  if (!workspace.editable)
    return (
      <Text style={styles.hint}>オンラインで設定を確認・変更できます。</Text>
    );
  async function remove(task: RecurringTask) {
    if (!workspace.editable || lock.current || loading) return;
    lock.current = true;
    setBusy(task.id);
    setError(null);
    const input = { id: task.id, version: task.version, kind: "delete" };
    pending.current = operationFor(pending.current, input, Crypto.randomUUID);
    try {
      await api.recurringTasks.delete({
        id: task.id,
        version: task.version,
        operationId: pending.current.id,
      });
      if (!mounted.current) return;
      pending.current = null;
      setDeleting(null);
      setNotice("定期タスクの設定を削除しました。作成済みのタスクは残ります。");
      setRevision((current) => current + 1);
      const refreshed = await workspace.refresh(true);
      if (!refreshed && mounted.current)
        setNotice(
          "設定は削除しました。タスクの再読み込みはホームから再試行してください。",
        );
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(null);
    }
  }
  return (
    <>
      <View style={styles.list}>
        {notice && (
          <Text accessibilityRole="alert" style={styles.hint}>
            {notice}
          </Text>
        )}
        {(error || moreError) && (
          <View style={styles.list}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error ?? moreError}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={loading || !!busy}
              style={styles.button}
              onPress={() =>
                error ? setRevision((current) => current + 1) : void more()
              }
            >
              <Text style={styles.link}>
                {error ? "再読み込み" : "続きを再試行"}
              </Text>
            </Pressable>
          </View>
        )}
        {loading && <ActivityIndicator color={colors.primary} />}
        {!loading && !error && !tasks.length && (
          <Text style={styles.hint}>
            定期タスクはまだありません。タスク追加時に「定期タスクにする」を選択してください。
          </Text>
        )}
        {!error &&
          tasks.map((task) => {
            const project = workspace.data?.projects.find(
              (p) => p.id === task.projectId,
            );
            const next = recurrenceDates(
              task.template,
              task.rule,
              task.nextOccurrence,
            );
            return (
              <View
                key={task.id}
                style={[
                  styles.card,
                  { borderLeftColor: project?.color ?? colors.border },
                ]}
              >
                <Text style={styles.hint}>
                  {project?.emoji} {project?.name}
                </Text>
                <Text style={styles.cardTitle}>{task.template.title}</Text>
                <Text style={styles.text}>
                  {recurrenceLabel(task.rule)} · 期限の{task.rule.advanceDays}
                  日前に追加
                </Text>
                <Text style={styles.hint}>
                  {task.active && task.canRun ? "自動追加中" : "停止中"}
                  {task.active && !task.canRun
                    ? "（作成者がプロジェクトから離れたため）"
                    : ""}
                </Text>
                {task.active && task.canRun && next && (
                  <Text style={styles.hint}>
                    次回の期限：{next.deadlineDay}
                    {"\n"}追加日：{task.nextAddDate}
                  </Text>
                )}
                <Pressable
                  accessibilityRole="button"
                  disabled={!!busy || loading}
                  style={[
                    styles.button,
                    (!!busy || loading) && styles.disabled,
                  ]}
                  onPress={() => void toggle(task)}
                >
                  <Text style={styles.link}>
                    {busy === task.id
                      ? "保存中…"
                      : task.active && task.canRun
                        ? "停止する"
                        : "再開する"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={!!busy || loading}
                  style={[
                    styles.button,
                    (!!busy || loading) && styles.disabled,
                  ]}
                  onPress={() => {
                    setError(null);
                    setNotice(null);
                    setEditing(task);
                  }}
                >
                  <Text style={styles.link}>編集</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={!!busy || loading}
                  style={[
                    styles.button,
                    (!!busy || loading) && styles.disabled,
                  ]}
                  onPress={() => {
                    setError(null);
                    setDeleting(task);
                  }}
                >
                  <Text style={styles.error}>設定を削除</Text>
                </Pressable>
              </View>
            );
          })}
        {!error && !moreError && cursor && (
          <Pressable
            accessibilityRole="button"
            disabled={loading || !!busy}
            style={styles.button}
            onPress={() => void more()}
          >
            <Text style={styles.link}>さらに表示</Text>
          </Pressable>
        )}
      </View>
      {editing && (
        <RecurringEditSheet
          key={`${editing.id}:${editing.version}`}
          task={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setNotice(
              "定期タスクを更新しました。これから追加するタスクに反映します。",
            );
            setRevision((current) => current + 1);
            await workspace.refresh(true);
          }}
        />
      )}
      <ConfirmActionSheet
        title="定期タスクの設定を削除"
        visible={!!deleting}
        confirmText="設定を削除する"
        busy={!!busy}
        disabled={!workspace.editable || loading}
        error={error}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void remove(deleting);
        }}
      >
        <Text style={styles.text}>
          「{deleting?.template.title}」の繰り返し設定を削除しますか？
        </Text>
        <Text style={styles.hint}>
          今後の自動追加を終了します。作成済みのタスクは残ります。設定の削除は取り消せません。
        </Text>
      </ConfirmActionSheet>
    </>
  );
}

// Edits what the schedule adds from now on. Tasks already added keep their content.
function RecurringEditSheet({
  task,
  onClose,
  onSaved,
}: {
  task: RecurringTask;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [title, setTitle] = useState(task.template.title);
  const [description, setDescription] = useState(task.template.description);
  const [priority, setPriority] = useState<Priority>(task.template.priority);
  const [assigneeId, setAssigneeId] = useState(task.template.assigneeId);
  const [advanceDays, setAdvanceDays] = useState(String(task.rule.advanceDays));
  const [categoryIds, setCategoryIds] = useState(
    task.template.categoryIds ?? [],
  );
  const [addingCategory, setAddingCategory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const categories = workspace.data?.categories;
  const people =
    workspace.data?.people.filter(
      (person) => person.projectId === task.projectId,
    ) ?? [];
  async function save() {
    if (!workspace.editable || busy) return;
    const parsed = recurringTaskEditSchema.safeParse({
      title,
      description,
      priority,
      assigneeId,
      advanceDays: /^\d+$/.test(advanceDays.trim())
        ? Number(advanceDays.trim())
        : Number.NaN,
      // Without a list of categories (an old cache) the saved ones stay.
      categoryIds:
        categories &&
        categoriesInProject(categoryIds, categories, task.projectId).ids,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    const input = { ...parsed.data, id: task.id, version: task.version };
    pending.current = operationFor(pending.current, input, Crypto.randomUUID);
    setBusy(true);
    setError(null);
    let saved = false;
    try {
      await api.recurringTasks.update({
        ...input,
        operationId: pending.current.id,
      });
      pending.current = null;
      saved = true;
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
    // The update is stored; a failed reload afterwards is not a save error
    // and must not leave the sheet open on an outdated version.
    if (saved) await onSaved().catch(() => undefined);
  }
  return (
    <ModalSheet
      title="定期タスクを編集"
      visible
      onClose={() => {
        if (busy) return;
        const changed =
          title !== task.template.title ||
          description !== task.template.description ||
          priority !== task.template.priority ||
          assigneeId !== task.template.assigneeId ||
          pickedKey(categoryIds) !== pickedKey(task.template.categoryIds) ||
          advanceDays !== String(task.rule.advanceDays);
        if (!changed) onClose();
        else
          Alert.alert("未保存の変更", "変更を保存せずに閉じますか？", [
            { text: "編集を続ける", style: "cancel" },
            {
              text: "保存せずに閉じる",
              style: "destructive",
              onPress: onClose,
            },
          ]);
      }}
    >
      <ScrollView
        contentContainerStyle={styles.sheet}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.hint}>
          これから追加するタスクに反映します。追加済みのタスクは変わりません。期限と繰り返しの間隔（
          {recurrenceLabel(task.rule)}
          ）を変えるときは、設定を削除して作り直してください。
        </Text>
        <Text style={styles.label}>タイトル</Text>
        <TextInput
          accessibilityLabel="タイトル"
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          maxLength={200}
          editable={!busy}
        />
        <Text style={styles.label}>説明</Text>
        <TextInput
          accessibilityLabel="説明"
          style={[styles.input, styles.multiline]}
          value={description}
          onChangeText={setDescription}
          maxLength={10000}
          multiline
          textAlignVertical="top"
          editable={!busy}
        />
        <TaskCategoryField
          projectId={task.projectId}
          picked={categoryIds}
          onPick={setCategoryIds}
          disabled={busy || !workspace.editable}
          adding={addingCategory}
          onAdding={setAddingCategory}
        />
        <Text style={styles.label}>優先度</Text>
        <View style={styles.projects}>
          {(Object.keys(PRIORITY_LABELS) as Priority[]).map((item) => (
            <Pressable
              key={item}
              accessibilityRole="radio"
              accessibilityState={{ checked: priority === item }}
              disabled={busy}
              onPress={() => setPriority(item)}
              style={[styles.chip, priority === item && styles.selectedChip]}
            >
              <Text style={styles.text}>{PRIORITY_LABELS[item]}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.label}>担当者</Text>
        <View style={styles.projects}>
          {[{ id: null, name: "未割り当て" }, ...people].map((person) => (
            <Pressable
              key={person.id ?? "none"}
              accessibilityRole="radio"
              accessibilityState={{ checked: assigneeId === person.id }}
              disabled={busy}
              onPress={() => setAssigneeId(person.id)}
              style={[
                styles.chip,
                assigneeId === person.id && styles.selectedChip,
              ]}
            >
              <Text style={styles.text}>{person.name}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.label}>期限の何日前に追加するか</Text>
        <TextInput
          accessibilityLabel="期限の何日前に追加するか"
          style={styles.input}
          value={advanceDays}
          onChangeText={setAdvanceDays}
          keyboardType="number-pad"
          maxLength={3}
          editable={!busy}
        />
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
      </ScrollView>
      <View style={styles.sheetFooter}>
        <Pressable
          accessibilityRole="button"
          disabled={busy || !workspace.editable}
          onPress={() => void save()}
          style={[
            styles.primary,
            (busy || !workspace.editable) && styles.disabled,
          ]}
        >
          {busy ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={styles.primaryText}>保存する</Text>
          )}
        </Pressable>
      </View>
    </ModalSheet>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    header: {
      padding: 20,
      gap: 15,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    title: { fontSize: 23, fontWeight: "700", color: colors.foreground },
    content: { padding: 20, paddingBottom: 40, gap: 16 },
    label: { fontSize: 14, fontWeight: "700", color: colors.foreground },
    text: { fontSize: 14, color: colors.foreground, lineHeight: 22 },
    hint: { fontSize: 13, color: colors.mutedForeground, lineHeight: 22 },
    link: { fontSize: 15, color: colors.primary, fontWeight: "700" },
    projects: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
      padding: 12,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    selectedChip: {
      borderColor: colors.primary,
      backgroundColor: colors.muted,
    },
    list: { gap: 14 },
    card: {
      padding: 16,
      borderRadius: 16,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderLeftWidth: 4,
      borderColor: colors.border,
      gap: 8,
    },
    cardTitle: { fontSize: 18, fontWeight: "700", color: colors.foreground },
    button: {
      paddingVertical: 12,
      paddingHorizontal: 16,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
    },
    disabled: { opacity: 0.5 },
    error: { color: colors.destructive, fontSize: 14 },
    sheet: { padding: 16, gap: 10 },
    input: {
      color: colors.foreground,
      backgroundColor: colors.background,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: 12,
      minHeight: 45,
      fontSize: 15,
    },
    multiline: { height: 105 },
    sheetFooter: {
      padding: 16,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    primary: {
      backgroundColor: colors.primary,
      borderRadius: 14,
      alignItems: "center",
      padding: 15,
      minHeight: 48,
    },
    primaryText: {
      color: colors.primaryForeground,
      fontSize: 14,
      fontWeight: "700",
    },
  });
