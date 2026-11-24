import {
  type Project,
  type TaskDraft,
  taskDraftLabel,
  taskDraftVersionKey,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { ModalSheet } from "./ModalSheet";

// The person's saved task drafts, newest first. Picking one continues it in
// the task editor; each can also be deleted.
export function TaskDraftList({
  visible,
  projects,
  editable,
  uploading,
  saving,
  currentDraftId,
  onClose,
  onOpen,
}: {
  visible: boolean;
  projects: Pick<Project, "id" | "name" | "emoji">[];
  editable: boolean;
  // A file still uploading would be lost on leaving, so no draft opens
  // until it finishes.
  uploading: boolean;
  // The editor is saving: opening another draft now would replace the form
  // under that save.
  saving: boolean;
  // The draft already open in the editor, which is not offered again.
  currentDraftId?: string;
  onClose: () => void;
  onOpen: (draft: TaskDraft) => void;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const [drafts, setDrafts] = useState<TaskDraft[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Each draft's deletion keeps its operation until it succeeds, so a retry
  // replays it instead of failing against a draft already gone, even after
  // other drafts were deleted meanwhile.
  const deletions = useRef(new Map<string, string>());
  // Only the latest request's answer is shown: an earlier one that arrives
  // late never puts an old list back.
  const latestLoad = useRef(0);
  const load = useCallback(async () => {
    const request = ++latestLoad.current;
    setError("");
    try {
      const { drafts: listed } = await api.drafts.list();
      if (request !== latestLoad.current) return;
      setDrafts(listed);
      // A deletion is kept for retry only while its version is still listed.
      const current = new Set(listed.map(taskDraftVersionKey));
      for (const key of deletions.current.keys())
        if (!current.has(key)) deletions.current.delete(key);
    } catch (cause) {
      if (request === latestLoad.current) setError(errorMessage(cause));
    }
  }, []);
  useEffect(() => {
    if (!visible) return;
    // Another device may have changed the drafts: never show the old list.
    setDrafts(null);
    void load();
  }, [visible, load]);
  async function remove(draft: TaskDraft) {
    setBusy(true);
    setError("");
    try {
      const key = taskDraftVersionKey(draft);
      const operationId = deletions.current.get(key) ?? Crypto.randomUUID();
      deletions.current.set(key, operationId);
      await api.drafts.delete({
        id: draft.id,
        version: draft.version,
        operationId,
      });
      deletions.current.delete(key);
      await load();
    } catch (cause) {
      // Reload first: loading clears the message.
      await load();
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  const shown = drafts?.filter((draft) => draft.id !== currentDraftId) ?? [];
  return (
    <ModalSheet title="タスクの下書き" visible={visible} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.hint}>
          下書きはアカウントに保存され、ほかの端末でも続きを書けます。添付ファイルは保存されません。
        </Text>
        {uploading && (
          <Text style={styles.hint}>
            添付ファイルのアップロードが終わるまで、下書きは開けません。
          </Text>
        )}
        {drafts === null && !error && (
          <ActivityIndicator color={colors.primary} />
        )}
        {drafts !== null && !shown.length && (
          <Text style={styles.empty}>
            {drafts.length
              ? "ほかの下書きはありません（いま開いている下書きは一覧に出しません）。"
              : "下書きはありません。"}
          </Text>
        )}
        {shown.map((draft) => {
          const project = projects.find((item) => item.id === draft.projectId);
          return (
            <View key={draft.id} style={styles.row} testID="task-draft-row">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`下書き「${taskDraftLabel(draft.fields)}」の続きを書く`}
                // Opening fetches the draft, which needs the connection.
                disabled={!editable || busy || uploading || saving}
                onPress={() => onOpen(draft)}
                style={styles.open}
              >
                <Text style={styles.title} numberOfLines={2}>
                  {taskDraftLabel(draft.fields)}
                </Text>
                <Text style={styles.hint}>
                  {project
                    ? `${project.emoji ? `${project.emoji} ` : ""}${project.name} · `
                    : ""}
                  {new Date(draft.updatedAt).toLocaleString("ja-JP", {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  に保存
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`下書き「${taskDraftLabel(draft.fields)}」を削除`}
                disabled={!editable || busy || uploading || saving}
                onPress={() =>
                  Alert.alert(
                    "下書きを削除",
                    "この下書きを削除します。元に戻せません。",
                    [
                      { text: "キャンセル", style: "cancel" },
                      {
                        text: "削除",
                        style: "destructive",
                        onPress: () => void remove(draft),
                      },
                    ],
                  )
                }
                style={styles.remove}
              >
                <Text
                  style={[
                    styles.removeText,
                    (!editable || busy || uploading || saving) &&
                      styles.disabled,
                  ]}
                >
                  削除
                </Text>
              </Pressable>
            </View>
          );
        })}
        {!!error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
      </ScrollView>
    </ModalSheet>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    content: { padding: 20, gap: 12 },
    hint: { color: colors.mutedForeground, fontSize: 12, lineHeight: 19 },
    empty: {
      color: colors.mutedForeground,
      textAlign: "center",
      padding: 20,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      backgroundColor: colors.background,
    },
    open: { flex: 1, padding: 14, gap: 4 },
    title: { color: colors.foreground, fontSize: 15, fontWeight: "700" },
    remove: {
      minWidth: 56,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    removeText: { color: colors.destructive, fontWeight: "700", fontSize: 13 },
    disabled: { opacity: 0.4 },
    error: { color: colors.destructive, fontSize: 13 },
  });
