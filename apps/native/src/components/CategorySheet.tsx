import {
  categoryFieldsSchema,
  newCategoryLook,
  PROJECT_COLORS,
  type TaskCategory,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { useRef, useState } from "react";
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
import { api, errorMessage } from "../lib/api";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { EmojiPicker } from "./EmojiPicker";
import { ModalSheet } from "./ModalSheet";

/** Makes a category of the project, or changes `category`. Mounted only while open. */
export function CategorySheet({
  projectId,
  category,
  siblings,
  submitLabel,
  onSaved,
  onDeleted,
  onClose,
}: {
  projectId: string;
  category?: TaskCategory;
  // The project's other categories.
  siblings: TaskCategory[];
  submitLabel: string;
  onSaved: (category: TaskCategory) => void;
  // Offers to delete it. Only for the host. `read` is false when it is gone
  // but the list could not be read again, so that it still shows.
  onDeleted?: (category: TaskCategory, read: boolean) => void;
  onClose: () => void;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  // What the fields started from: a change made elsewhere since is shown, and
  // refused as a conflict, instead of being overwritten.
  const [base, setBase] = useState(category);
  const [look] = useState(() => category ?? newCategoryLook(siblings));
  const [name, setName] = useState(category?.name ?? "");
  const [emoji, setEmoji] = useState(look.emoji);
  const [color, setColor] = useState<string>(look.color);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const pending = useRef<PendingOperation | null>(null);
  const disabled = !workspace.editable || busy !== null;
  // Deleted or changed elsewhere while this is open. What was typed stays.
  const latest = workspace.data?.categories?.find(
    ({ id }) => id === category?.id,
  );
  const gone =
    category && !busy && Boolean(workspace.data?.categories) && !latest;
  const newer =
    base && !busy && latest && latest.version > base.version ? latest : null;
  const blocked = disabled || gone || Boolean(newer);
  const sameEmoji = siblings.find((other) => other.emoji === emoji);
  const changed = base
    ? name !== base.name || emoji !== base.emoji || color !== base.color
    : Boolean(name.trim());

  function operationId(input: object) {
    pending.current = operationFor(pending.current, input, Crypto.randomUUID);
    return pending.current.id;
  }
  async function run(kind: "save" | "delete", work: () => Promise<void>) {
    if (!workspace.editable || lock.current) return;
    lock.current = true;
    setBusy(kind);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(errorMessage(cause));
      // The list may have changed elsewhere.
      void workspace.refresh(true);
    } finally {
      lock.current = false;
      setBusy(null);
    }
  }
  function save() {
    const parsed = categoryFieldsSchema.safeParse({ name, emoji, color });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "入力を確認してください");
      return;
    }
    const fields = parsed.data;
    void run("save", async () => {
      let saved: TaskCategory;
      if (base) {
        const input = { ...fields, id: base.id, version: base.version };
        const { version } = await api.categories.update({
          ...input,
          operationId: operationId(input),
        });
        saved = { ...base, ...fields, version };
      } else {
        const input = { ...fields, projectId };
        const { id } = await api.categories.create({
          ...input,
          operationId: operationId(input),
        });
        saved = {
          ...fields,
          id,
          projectId,
          position: Math.max(-1, ...siblings.map((c) => c.position)) + 1,
          version: 1,
        };
      }
      workspace.rememberCategory(saved);
      onSaved(saved);
      void workspace.refresh(true);
    });
  }
  function confirmDelete(target: TaskCategory) {
    Alert.alert(
      "カテゴリを削除",
      `「${target.emoji} ${target.name}」を削除しますか？\nタスクは消えません。このカテゴリだけが、参加者全員のタスクから外れます。元に戻すことはできません。`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除する",
          style: "destructive",
          onPress: () =>
            void run("delete", async () => {
              const input = { id: target.id };
              await api.categories.delete({
                ...input,
                operationId: operationId({ ...input, kind: "delete" }),
              });
              // Until then the list would still offer it.
              const read = await workspace.refresh(true);
              onDeleted?.(target, read);
            }),
        },
      ],
    );
  }
  function close() {
    if (busy) return;
    if (picking) setPicking(false);
    else if (!changed) onClose();
    else
      Alert.alert("未保存の変更", "カテゴリを保存せずに閉じますか？", [
        { text: "編集を続ける", style: "cancel" },
        { text: "保存せずに閉じる", style: "destructive", onPress: onClose },
      ]);
  }
  return (
    <ModalSheet
      visible
      title={
        picking
          ? "カテゴリの絵文字"
          : category
            ? "カテゴリを編集"
            : "新しいカテゴリ"
      }
      onClose={close}
    >
      {picking ? (
        <EmojiPicker
          userId={workspace.userId ?? ""}
          value={emoji}
          disabled={disabled}
          onChoose={(value) => {
            if (value) setEmoji(value);
            setPicking(false);
          }}
        />
      ) : (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.form}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.nameRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`カテゴリの絵文字を選択（今は ${emoji}）`}
              disabled={disabled}
              onPress={() => setPicking(true)}
              style={[styles.emoji, { borderColor: color }]}
            >
              <Text style={styles.emojiText}>{emoji}</Text>
            </Pressable>
            <TextInput
              accessibilityLabel="カテゴリの名前"
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder="例：デザイン"
              placeholderTextColor={colors.mutedForeground}
              maxLength={40}
              editable={!disabled}
              returnKeyType="done"
            />
          </View>
          {sameEmoji && (
            <Text accessibilityLiveRegion="polite" style={styles.hint}>
              {emoji} は「{sameEmoji.name}
              」で使用中です。違う絵文字にすると、見分けやすくなります。
            </Text>
          )}
          <View style={styles.colors}>
            {PROJECT_COLORS.map((item) => (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityLabel={`カラー ${item}`}
                accessibilityState={{ selected: color === item, disabled }}
                disabled={disabled}
                onPress={() => setColor(item)}
                style={[styles.color, { backgroundColor: item }]}
              >
                <Text style={styles.check}>{color === item ? "✓" : ""}</Text>
              </Pressable>
            ))}
          </View>
          {newer && (
            <>
              <Text accessibilityRole="alert" style={styles.error}>
                このカテゴリは、ほかの端末で「{newer.emoji} {newer.name}
                」に変更されています。
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={disabled}
                onPress={() => {
                  setBase(newer);
                  setName(newer.name);
                  setEmoji(newer.emoji);
                  setColor(newer.color);
                  setError(null);
                }}
                style={styles.reload}
              >
                <Text style={styles.link}>最新の内容を読み込む</Text>
              </Pressable>
            </>
          )}
          {error && !gone && !newer && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
          {gone && (
            <Text accessibilityRole="alert" style={styles.error}>
              このカテゴリは、ほかの参加者が削除しました。
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: blocked }}
            disabled={blocked}
            onPress={save}
            style={[styles.save, blocked && styles.disabled]}
          >
            {busy === "save" ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <Text style={styles.saveText}>{submitLabel}</Text>
            )}
          </Pressable>
          {base && onDeleted && !gone && (
            <Pressable
              accessibilityRole="button"
              // Not by the name it no longer has.
              accessibilityState={{ disabled: blocked }}
              disabled={blocked}
              onPress={() => confirmDelete(base)}
              style={[styles.delete, blocked && styles.disabled]}
            >
              <Text style={styles.error}>
                {busy === "delete" ? "削除中…" : "カテゴリを削除"}
              </Text>
            </Pressable>
          )}
          {!workspace.editable && (
            <Text style={styles.hint}>
              オフラインや接続エラーの間は保存できません。
            </Text>
          )}
        </ScrollView>
      )}
    </ModalSheet>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    // Shorter than its content when the keyboard is up.
    scroll: { flexGrow: 0, flexShrink: 1 },
    form: { padding: 20, gap: 16 },
    nameRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    emoji: {
      minWidth: 50,
      height: 50,
      borderWidth: 2,
      borderRadius: 12,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
    emojiText: { color: colors.foreground, fontSize: 24 },
    input: {
      flex: 1,
      minHeight: 50,
      borderWidth: 1,
      borderColor: colors.input,
      backgroundColor: colors.card,
      color: colors.foreground,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 11,
      fontSize: 16,
    },
    colors: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    color: {
      width: 44,
      height: 44,
      borderRadius: 11,
      alignItems: "center",
      justifyContent: "center",
    },
    check: { color: "#fff", fontSize: 24 },
    hint: { color: colors.mutedForeground, fontSize: 13, lineHeight: 20 },
    error: { color: colors.destructive, fontSize: 14, lineHeight: 21 },
    save: {
      minHeight: 50,
      padding: 14,
      borderRadius: 14,
      backgroundColor: colors.primary,
      alignItems: "center",
      justifyContent: "center",
    },
    saveText: {
      color: colors.primaryForeground,
      fontSize: 15,
      fontWeight: "700",
    },
    reload: {
      minHeight: 44,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    link: { color: colors.primary, fontSize: 15 },
    delete: { minHeight: 44, alignItems: "center", justifyContent: "center" },
    disabled: { opacity: 0.5 },
  });
