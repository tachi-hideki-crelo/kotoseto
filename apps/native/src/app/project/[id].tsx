import {
  isProjectHost,
  PROJECT_COLORS,
  PROJECT_EMOJIS,
  type Project,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Avatar } from "../../components/Avatar";
import { CompletionNotificationSetting } from "../../components/CompletionNotificationSetting";
import { ConfirmActionSheet } from "../../components/ConfirmActionSheet";
import { ModalSheet } from "../../components/ModalSheet";
import { ProjectInvitation } from "../../components/ProjectInvitation";
import { SafetySheet, type SafetyTarget } from "../../components/SafetySheet";
import { api, errorMessage } from "../../lib/api";
import { ipadContentWidth } from "../../lib/ipad-layout";
import {
  useKeyboardSafeEdges,
  useRevealFocusedInput,
} from "../../lib/keyboard-safe-area";
import { operationFor, type PendingOperation } from "../../lib/operation";
import { type AppColors, useThemedStyles } from "../../lib/theme";
import { useWorkspace } from "../../lib/workspace";

export default function ProjectRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const workspace = useWorkspace();
  const project = workspace.data?.projects.find((project) => project.id === id);
  const { styles } = useThemedStyles(createStyles);
  const lastSeen = useRef<string | null>(null);
  useEffect(() => {
    if (project?.id) lastSeen.current = id;
    else if (id !== "new" && lastSeen.current === id && workspace.editable)
      router.replace({ pathname: "/", params: { mode: "page" } });
  }, [id, project?.id, workspace.editable]);
  if (
    (id === "new" && !workspace.data?.workspace) ||
    (id !== "new" && !project)
  )
    return (
      <SafeAreaView style={styles.page}>
        <Text style={styles.error}>
          このプロジェクトの設定を開けませんでした。
        </Text>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>戻る</Text>
        </Pressable>
      </SafeAreaView>
    );
  return <ProjectEditor key={`${workspace.userId}:${id}`} project={project} />;
}
function ProjectEditor({ project }: { project?: Project }) {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [color, setColor] = useState(project?.color ?? PROJECT_COLORS[0]);
  const [emoji, setEmoji] = useState<Project["emoji"]>(project?.emoji ?? null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 通報・ブロックの結果は、押したメンバーの行に出す（上の notice は保存ボタンの上で、
  // メンバー一覧が下にあると画面の外になる）。
  const [safetyNotice, setSafetyNotice] = useState<{
    userId: string;
    text: string;
  } | null>(null);
  const [friendReloadNeeded, setFriendReloadNeeded] = useState(false);
  // 通報・ブロックのシートは画面に 1 つ。閉じても target は残し、書きかけを守る。
  const [safety, setSafety] = useState<{
    target: SafetyTarget;
    open: boolean;
  } | null>(null);
  const blockedUserIds = workspace.data?.blockedUserIds ?? [];
  const friendAdded = workspace.data?.friendUserIds ?? [];
  const [action, setAction] = useState<{
    kind: "delete" | "leave" | "remove" | "transfer";
    userId?: string;
    name?: string;
  } | null>(null);
  const actionOperation = useRef<PendingOperation | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const lock = useRef(false),
    savedId = useRef<string | null>(null);
  const form = useRef<ScrollViewInstance>(null);
  const safeEdges = useKeyboardSafeEdges();
  const formContent = useRevealFocusedInput(form);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const disabled = !workspace.editable || busy;
  const canManage = !project || isProjectHost(project, workspace.userId ?? "");
  const editDisabled = disabled || !canManage;
  function chooseEmoji(value: Project["emoji"]) {
    setEmoji(value);
    setEmojiOpen(false);
  }
  async function save() {
    if (editDisabled || lock.current || !workspace.data?.workspace) return;
    const input = {
      name: name.trim(),
      description,
      color,
      emoji,
    };
    if (!input.name) {
      setError("プロジェクト名を入力してください");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!savedId.current) {
        const fields = project
          ? { ...input, id: project.id }
          : { ...input, workspaceId: workspace.data.workspace.id };
        pending.current = operationFor(
          pending.current,
          fields,
          Crypto.randomUUID,
        );
        const result = project
          ? await api.projects.update({
              ...input,
              id: project.id,
              operationId: pending.current.id,
            })
          : await api.projects.create({
              ...input,
              workspaceId: workspace.data.workspace.id,
              operationId: pending.current.id,
            });
        savedId.current = result.id;
        if (!mounted.current) return;
        pending.current = null;
      }
      const refreshed = await workspace.refresh(true);
      if (!mounted.current) return;
      if (!refreshed) {
        setError("保存は完了しました。画面の再読み込みを再試行してください。");
        return;
      }
      if (project) router.back();
      else
        router.replace({
          pathname: "/",
          params: { project: savedId.current, mode: "page" },
        });
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function runAction() {
    if (!project || !action || disabled || lock.current) return;
    if (action.kind !== "leave" && !canManage) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    const fields = {
      kind: action.kind,
      projectId: project.id,
      userId: action.userId,
    };
    actionOperation.current = operationFor(
      actionOperation.current,
      fields,
      Crypto.randomUUID,
    );
    const operationId = actionOperation.current.id;
    try {
      if (action.kind === "delete")
        await api.projects.delete({ id: project.id, operationId });
      else if (action.kind === "leave")
        await api.projects.leave({ projectId: project.id, operationId });
      else if (action.userId && action.kind === "transfer")
        await api.projects.transferHost({
          projectId: project.id,
          userId: action.userId,
          operationId,
        });
      else if (action.userId)
        await api.projects.removeMember({
          projectId: project.id,
          userId: action.userId,
          operationId,
        });
      else return;
      actionOperation.current = null;
      if (mounted.current) {
        setAction(null);
        if (action.kind === "remove") setNotice("メンバーを追放しました。");
        else if (action.kind === "transfer") setNotice("ホストを譲りました。");
        else router.replace({ pathname: "/", params: { mode: "page" } });
      }
      const refreshed = await workspace.refresh(true);
      if (!refreshed && mounted.current)
        setError("操作は完了しました。画面の再読み込みを再試行してください。");
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function addFriend(userId: string) {
    if (!project || disabled || lock.current || friendReloadNeeded) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    const fields = { projectId: project.id, userId };
    let saved = false;
    try {
      await api.friends.add({
        ...fields,
        operationId: Crypto.randomUUID(),
      });
      if (!mounted.current) return;
      saved = true;
      if (mounted.current) {
        setFriendReloadNeeded(true);
        setNotice("ともだちリストに追加しました。");
      }
      const refreshed = await workspace.refresh(true);
      if (!refreshed && mounted.current)
        setError("追加は完了しました。画面の再読み込みを再試行してください。");
      else if (mounted.current) setFriendReloadNeeded(false);
    } catch (cause) {
      if (mounted.current)
        setError(
          `${saved ? "追加は完了しました。" : ""}${errorMessage(cause)}`,
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  // 通報とブロックは保存済み。再読み込みに失敗しても、次の同期で追いつくので
  // エラーは出さない。投げない・待たせない。
  function reloadAfterSafety() {
    void Promise.resolve()
      .then(() => workspace.refresh(true))
      .catch(() => false);
  }
  async function retryMemberFriend() {
    if (lock.current || busy) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!(await workspace.refresh(true)))
        throw new Error(
          "最新の状態を取得できませんでした。再読み込みしてください。",
        );
      if (mounted.current) setFriendReloadNeeded(false);
    } catch (cause) {
      if (mounted.current)
        setError(`追加は完了しました。${errorMessage(cause)}`);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <SafeAreaView style={styles.page} edges={safeEdges}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => router.back()}
        >
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {project ? "プロジェクトの設定" : "新しいプロジェクト"}
        </Text>
      </View>
      <ScrollView
        ref={form}
        innerViewRef={formContent}
        contentContainerStyle={[styles.form, ipadContentWidth(720)]}
      >
        <Text style={styles.label}>プロジェクト名</Text>
        <View style={styles.nameRow}>
          <TextInput
            accessibilityLabel="プロジェクト名"
            style={[styles.input, styles.nameInput]}
            value={name}
            onChangeText={setName}
            maxLength={60}
            editable={!editDisabled && !savedId.current}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="プロジェクトの絵文字を選択"
            accessibilityState={{ expanded: emojiOpen }}
            disabled={editDisabled || Boolean(savedId.current)}
            onPress={() => setEmojiOpen(true)}
            style={styles.emoji}
          >
            <Text style={styles.emojiText}>{emoji ?? "☺"}</Text>
          </Pressable>
        </View>
        <Text style={styles.label}>説明</Text>
        <TextInput
          accessibilityLabel="説明"
          style={styles.input}
          value={description}
          onChangeText={setDescription}
          maxLength={500}
          multiline
          editable={!editDisabled && !savedId.current}
        />
        <Text style={styles.label}>プロジェクトカラー</Text>
        <View style={styles.options}>
          {PROJECT_COLORS.map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`カラー ${item}`}
              accessibilityState={{ selected: color === item }}
              disabled={editDisabled || Boolean(savedId.current)}
              onPress={() => setColor(item)}
              style={[styles.emoji, { backgroundColor: item }]}
            >
              <Text style={{ color: "#fff", fontSize: 24 }}>
                {color === item ? "✓" : ""}
              </Text>
            </Pressable>
          ))}
        </View>
        {project && (
          <CompletionNotificationSetting
            target={{ projectId: project.id }}
            disabled={disabled}
          />
        )}
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {friendReloadNeeded && (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void retryMemberFriend()}
          >
            <Text style={styles.link}>
              {busy ? "読み込み中…" : "再読み込み"}
            </Text>
          </Pressable>
        )}
        {!canManage && (
          <Text style={styles.hint}>
            設定の編集・削除・メンバーの追放はホストが行えます。参加メンバーは下から退出できます。
          </Text>
        )}
        {notice && (
          <Text accessibilityRole="alert" style={styles.hint}>
            {notice}
          </Text>
        )}
        {canManage && (
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={() => void save()}
            style={[styles.save, disabled && { opacity: 0.5 }]}
          >
            {busy ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <Text style={styles.saveText}>
                {savedId.current
                  ? "画面を再読み込み"
                  : project
                    ? "設定を保存"
                    : "プロジェクトを作成"}
              </Text>
            )}
          </Pressable>
        )}
        {project && <Text style={styles.label}>プロジェクトのメンバー</Text>}
        {workspace.data?.people
          .filter((person) => person.projectId === project?.id)
          .map((person) => (
            <View key={person.id} style={styles.member}>
              <Avatar person={person} size={32} />
              <View style={styles.memberName}>
                <Text style={styles.label}>{person.name}</Text>
                <Text style={styles.hint}>
                  {person.id === project?.hostId ||
                  (project?.hostId === undefined && person.role === "admin")
                    ? "ホスト"
                    : "メンバー"}
                </Text>
                {person.id !== workspace.userId &&
                  !blockedUserIds.includes(person.id) && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${person.name}をともだちリストに追加`}
                      disabled={
                        disabled ||
                        friendReloadNeeded ||
                        friendAdded.includes(person.id)
                      }
                      style={styles.outlineButton}
                      onPress={() => void addFriend(person.id)}
                    >
                      <Text style={styles.link}>
                        {friendAdded.includes(person.id)
                          ? "追加済み"
                          : "ともだちリストに追加"}
                      </Text>
                    </Pressable>
                  )}
              </View>
              {project && canManage && person.id !== workspace.userId && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${person.name}にホストを譲る`}
                  disabled={disabled}
                  style={styles.outlineButton}
                  onPress={() => {
                    setError(null);
                    setAction({
                      kind: "transfer",
                      userId: person.id,
                      name: person.name,
                    });
                  }}
                >
                  <Text style={styles.link}>ホストを譲る</Text>
                </Pressable>
              )}
              {project &&
                canManage &&
                person.id !== workspace.userId &&
                person.id !== project.hostId && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${person.name}をプロジェクトから追放`}
                    disabled={disabled}
                    style={styles.outlineButton}
                    onPress={() => {
                      setError(null);
                      setAction({
                        kind: "remove",
                        userId: person.id,
                        name: person.name,
                      });
                    }}
                  >
                    <Text style={styles.error}>追放</Text>
                  </Pressable>
                )}
              {person.id !== workspace.userId && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${person.name}の通報・ブロック`}
                  hitSlop={8}
                  style={styles.outlineButton}
                  onPress={() => {
                    setNotice(null);
                    setSafetyNotice(null);
                    setSafety({
                      target: { userId: person.id, name: person.name },
                      open: true,
                    });
                  }}
                >
                  <Text style={styles.link}>…</Text>
                </Pressable>
              )}
              {safetyNotice?.userId === person.id && (
                <Text
                  accessibilityRole="alert"
                  style={[styles.hint, { width: "100%" }]}
                >
                  {safetyNotice.text}
                </Text>
              )}
            </View>
          ))}
        {project && (
          <View style={styles.lifecycle}>
            <Text style={styles.label}>
              {canManage ? "プロジェクトの削除" : "プロジェクトから退出"}
            </Text>
            <Text style={styles.hint}>
              {canManage
                ? "タスク・チャット・添付・定期タスク設定を、チーム全員の共有データから削除します。個人メモは残ります。"
                : "退出すると、このプロジェクトのタスクやチャットを見られなくなります。担当タスクは未割り当てになります。"}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={disabled}
              style={[styles.outlineButton, disabled && { opacity: 0.5 }]}
              onPress={() => {
                setError(null);
                setAction({ kind: canManage ? "delete" : "leave" });
              }}
            >
              <Text style={canManage ? styles.error : styles.link}>
                {canManage ? "プロジェクトを削除" : "プロジェクトから退出"}
              </Text>
            </Pressable>
          </View>
        )}
        {project && canManage && (
          <ProjectInvitation
            projectId={project.id}
            disabled={editDisabled}
            syncRevision={workspace.data?.serverTime ?? ""}
          />
        )}
      </ScrollView>
      {safety && workspace.data && (
        <SafetySheet
          key={`${safety.target.userId}:${safety.target.messageId ?? ""}`}
          snapshot={workspace.data}
          target={safety.target}
          visible={safety.open}
          disabled={!workspace.editable}
          onClose={() =>
            setSafety((current) => current && { ...current, open: false })
          }
          onDone={(text) =>
            setSafetyNotice({ userId: safety.target.userId, text })
          }
          onChanged={reloadAfterSafety}
        />
      )}
      <ModalSheet
        title="プロジェクトの絵文字"
        visible={emojiOpen}
        onClose={() => setEmojiOpen(false)}
      >
        <ScrollView contentContainerStyle={styles.emojiOptions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="絵文字なし"
            accessibilityState={{ selected: !emoji }}
            disabled={editDisabled}
            onPress={() => chooseEmoji(null)}
            style={[styles.emoji, !emoji && styles.selected]}
          >
            <Text style={styles.emojiText}>−</Text>
          </Pressable>
          {PROJECT_EMOJIS.map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`絵文字 ${item}`}
              accessibilityState={{ selected: emoji === item }}
              disabled={editDisabled}
              onPress={() => chooseEmoji(item)}
              style={[styles.emoji, emoji === item && styles.selected]}
            >
              <Text style={styles.emojiText}>{item}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </ModalSheet>
      <ConfirmActionSheet
        title={
          action?.kind === "delete"
            ? "プロジェクトを削除"
            : action?.kind === "leave"
              ? "プロジェクトから退出"
              : action?.kind === "transfer"
                ? "ホストを譲る"
                : "メンバーを追放"
        }
        visible={!!action}
        confirmText={
          action?.kind === "delete"
            ? "プロジェクトを削除する"
            : action?.kind === "leave"
              ? "退出する"
              : action?.kind === "transfer"
                ? "譲る"
                : "追放する"
        }
        busy={busy}
        disabled={!workspace.editable}
        error={error}
        onClose={() => setAction(null)}
        onConfirm={() => void runAction()}
      >
        <Text style={styles.label}>
          {action?.kind === "transfer"
            ? `「${action.name}」にホストを譲りますか？`
            : action?.kind === "remove"
              ? `「${action.name}」を「${project?.name}」から追放しますか？`
              : `「${project?.name}」${action?.kind === "delete" ? "を削除しますか？" : "から退出しますか？"}`}
        </Text>
        <Text style={styles.hint}>
          {action?.kind === "delete"
            ? "タスク・チャット・添付・定期タスク設定が共有データから削除されます。個人メモは残ります。この操作は取り消せません。"
            : action?.kind === "transfer"
              ? "譲ったあとは、プロジェクトの設定の変更・削除・メンバーの追放は新しいホストだけが行えます。元に戻すには、新しいホストから譲り返してもらう必要があります。"
              : "このプロジェクトへのアクセスを失います。担当タスクは未割り当てになり、このメンバーが作成した定期タスクの自動追加を停止します。再参加にはホストからの新しい招待が必要です。"}
        </Text>
      </ConfirmActionSheet>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 20,
      padding: 18,
    },
    heading: { fontSize: 18, fontWeight: "700", color: colors.foreground },
    form: { padding: 20, gap: 14 },
    label: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    input: {
      borderWidth: 1,
      borderColor: colors.input,
      backgroundColor: colors.card,
      color: colors.foreground,
      borderRadius: 12,
      padding: 14,
      fontSize: 16,
    },
    link: { color: colors.primary, fontSize: 15 },
    error: { color: colors.destructive, lineHeight: 21 },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    nameRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    nameInput: { flex: 1 },
    emojiText: { color: colors.foreground, fontSize: 24 },
    emojiOptions: {
      padding: 20,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
    },
    emoji: {
      minWidth: 44,
      height: 44,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 11,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
    selected: { borderColor: colors.primary, backgroundColor: colors.accent },
    save: {
      backgroundColor: colors.primary,
      padding: 16,
      borderRadius: 14,
      alignItems: "center",
    },
    saveText: {
      color: colors.primaryForeground,
      fontWeight: "700",
      fontSize: 15,
    },
    member: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 12,
      paddingVertical: 10,
    },
    memberName: { flex: 1, minWidth: 180, gap: 4 },
    hint: { color: colors.mutedForeground, lineHeight: 22, fontSize: 13 },
    outlineButton: {
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      alignItems: "center",
    },
    lifecycle: {
      borderTopWidth: 1,
      borderColor: colors.border,
      paddingTop: 20,
      gap: 14,
    },
  });
