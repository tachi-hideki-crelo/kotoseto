import {
  MAX_PROJECT_CATEGORIES,
  type Project,
  type TaskCategory,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { CategorySheet } from "./CategorySheet";
import { ModalSheet } from "./ModalSheet";

// After a change that is saved when the list could not be read again.
const unreadHint = (read: boolean) =>
  read ? "" : "。一覧には、次に読み込めたときに反映されます";

/** Where a project's members make, change and sort its categories. */
export function CategorySettings({
  project,
  canDelete,
  disabled,
  editing,
  onEditing,
}: {
  project: Project;
  canDelete: boolean;
  disabled: boolean;
  // What the sheet is open for. Meanwhile a ScrollView around this has to let
  // taps through; see TaskCategoryField.
  editing: TaskCategory | "new" | null;
  onEditing: (editing: TaskCategory | "new" | null) => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const all = workspace.data?.categories ?? [];
  const categories = all.filter(
    (category) => category.projectId === project.id,
  );
  // The new order until the workspace has it.
  const [order, setOrder] = useState<string[] | null>(null);
  const wanted = useRef<{ ids: string[]; done: string } | null>(null);
  // Saved, but reading the workspace again failed: the order saved stays
  // until a later read, whose time differs from this one.
  const [unread, setUnread] = useState<string | null>(null);
  const readAt = workspace.data?.serverTime ?? null;
  const latestRead = useRef(readAt);
  latestRead.current = readAt;
  if (unread !== null && unread !== readAt) {
    setUnread(null);
    setOrder(null);
  }
  // One added elsewhere meanwhile comes last, as in the project.
  const rank = (id: string) => {
    const index = order?.indexOf(id) ?? -1;
    return index < 0 ? categories.length : index;
  };
  const shown = order
    ? [...categories].sort((a, b) => rank(a.id) - rank(b.id))
    : categories;
  const sources = (workspace.data?.projects ?? [])
    .filter((other) => other.id !== project.id)
    .map((other) => ({
      project: other,
      count: all.filter((category) => category.projectId === other.id).length,
    }))
    .filter(({ count }) => count > 0);
  const [copying, setCopying] = useState(false);
  // Not to open again by itself once there is something to copy.
  if (copying && !sources.length) setCopying(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(false);
  const pending = useRef<PendingOperation | null>(null);
  const full = shown.length >= MAX_PROJECT_CATEGORIES;

  function begin() {
    setError(null);
    setNotice(null);
  }
  function operationId(input: object) {
    pending.current = operationFor(pending.current, input, Crypto.randomUUID);
    return pending.current.id;
  }
  // `work` reads the workspace again itself and returns what to say.
  async function run(work: () => Promise<string>): Promise<boolean> {
    if (disabled || lock.current) return false;
    lock.current = true;
    setBusy(true);
    begin();
    try {
      setNotice(await work());
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      await workspace.refresh(true);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  // Pressing on while an order is being saved counts too: the last order is
  // saved after it.
  async function move(index: number, step: -1 | 1) {
    const to = index + step;
    if (disabled || to < 0 || to >= shown.length) return;
    if (lock.current && !wanted.current) return;
    const saving = Boolean(wanted.current);
    const ids = shown.map(({ id }) => id);
    [ids[index], ids[to]] = [ids[to], ids[index]];
    wanted.current = {
      ids,
      done: `「${shown[index].name}」を${to + 1}番目に移動しました`,
    };
    setOrder(ids);
    if (saving) return;
    setUnread(null);
    let next = wanted.current;
    let read = true;
    const saved = await run(async () => {
      do {
        next = wanted.current ?? next;
        const input = { projectId: project.id, ids: next.ids };
        await api.categories.reorder({
          ...input,
          operationId: operationId(input),
        });
        pending.current = null;
        read = await workspace.refresh(true);
      } while (next !== wanted.current);
      return next.done;
    });
    wanted.current = null;
    if (saved && !read) setUnread(latestRead.current);
    else setOrder(null);
  }
  async function copy(from: Project) {
    const done = await run(async () => {
      const input = { fromProjectId: from.id, projectId: project.id };
      const { copied } = await api.categories.copy({
        ...input,
        operationId: operationId(input),
      });
      pending.current = null;
      const read = await workspace.refresh(true);
      return copied
        ? `「${from.name}」から${copied}個のカテゴリをコピーしました${unreadHint(read)}`
        : `「${from.name}」のカテゴリは、すべて同じ名前のものがあります`;
    });
    if (done) setCopying(false);
  }
  function finish(text: string) {
    onEditing(null);
    setNotice(text);
  }
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        カテゴリ
      </Text>
      <Text style={styles.hint}>
        {shown.length
          ? "このプロジェクトのタスクに付けられます。参加者全員で共有します。押すと編集できます。"
          : "カテゴリを作ると、タスクを種類ごとに見分けられます。参加者全員で共有します。"}
      </Text>
      {shown.map((category, index) => (
        <View key={category.id} style={styles.row}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${category.name}を編集`}
            accessibilityState={{ disabled: disabled || busy }}
            disabled={disabled || busy}
            onPress={() => {
              begin();
              onEditing(category);
            }}
            style={[
              styles.category,
              {
                borderColor: category.color,
                backgroundColor: `${category.color}24`,
              },
            ]}
          >
            <Text style={styles.emoji}>{category.emoji}</Text>
            <Text numberOfLines={1} style={styles.name}>
              {category.name}
            </Text>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
          {([-1, 1] as const).map((step) => {
            const off =
              disabled || index + step < 0 || index + step >= shown.length;
            return (
              <Pressable
                key={step}
                accessibilityRole="button"
                accessibilityLabel={`${category.name}を${step < 0 ? "上" : "下"}へ移動`}
                accessibilityState={{ disabled: off }}
                disabled={off}
                onPress={() => void move(index, step)}
                style={[styles.arrow, off && styles.disabled]}
              >
                <Text style={styles.link}>{step < 0 ? "↑" : "↓"}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
      {error && !copying && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {notice && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {notice}
        </Text>
      )}
      {full ? (
        <Text style={styles.hint}>
          カテゴリは1つのプロジェクトに{MAX_PROJECT_CATEGORIES}個までです。
        </Text>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: disabled || busy }}
            disabled={disabled || busy}
            onPress={() => {
              begin();
              onEditing("new");
            }}
            style={[styles.button, (disabled || busy) && styles.disabled]}
          >
            <Text style={styles.link}>＋ カテゴリを作る</Text>
          </Pressable>
          {sources.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: disabled || busy }}
              disabled={disabled || busy}
              onPress={() => {
                begin();
                // Else the first tap in the sheet would only close it.
                Keyboard.dismiss();
                setCopying(true);
              }}
              style={[styles.button, (disabled || busy) && styles.disabled]}
            >
              <Text style={styles.link}>ほかのプロジェクトからコピー</Text>
            </Pressable>
          )}
        </>
      )}
      {editing && (
        <CategorySheet
          projectId={project.id}
          category={editing === "new" ? undefined : editing}
          siblings={shown.filter(
            ({ id }) => editing === "new" || id !== editing.id,
          )}
          submitLabel={editing === "new" ? "作る" : "保存する"}
          onSaved={({ name }) =>
            finish(
              editing === "new"
                ? `「${name}」を作りました`
                : `「${name}」を保存しました`,
            )
          }
          onDeleted={
            canDelete
              ? ({ name }, read) =>
                  finish(`「${name}」を削除しました${unreadHint(read)}`)
              : undefined
          }
          onClose={() => onEditing(null)}
        />
      )}
      <ModalSheet
        title="カテゴリをコピー"
        visible={copying}
        onClose={() => {
          if (!busy) setCopying(false);
        }}
      >
        <ScrollView style={styles.scroll} contentContainerStyle={styles.sheet}>
          <Text style={styles.hint}>
            コピー元を選ぶと、「{project.name}
            」に無い名前のカテゴリだけを追加します。
          </Text>
          {sources.map(({ project: from, count }) => (
            <Pressable
              key={from.id}
              accessibilityRole="button"
              accessibilityLabel={`${from.name}からコピー`}
              accessibilityState={{ disabled: disabled || busy }}
              disabled={disabled || busy}
              onPress={() => void copy(from)}
              style={[styles.button, (disabled || busy) && styles.disabled]}
            >
              <Text style={styles.link}>
                {from.emoji ? `${from.emoji} ` : ""}
                {from.name}（{count}個）
              </Text>
            </Pressable>
          ))}
          {busy && <Text style={styles.hint}>コピー中…</Text>}
          {error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
        </ScrollView>
      </ModalSheet>
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    section: {
      borderTopWidth: 1,
      borderColor: colors.border,
      paddingTop: 20,
      gap: 12,
    },
    heading: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    hint: { color: colors.mutedForeground, lineHeight: 22, fontSize: 13 },
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    category: {
      flex: 1,
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderWidth: 1,
      borderRadius: 12,
      paddingHorizontal: 12,
    },
    emoji: { color: colors.foreground, fontSize: 18 },
    name: { flex: 1, color: colors.foreground, fontSize: 15 },
    chevron: { color: colors.mutedForeground, fontSize: 20 },
    arrow: {
      width: 44,
      height: 44,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 11,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
    button: {
      minHeight: 44,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    link: { color: colors.primary, fontSize: 15 },
    error: { color: colors.destructive, lineHeight: 21 },
    disabled: { opacity: 0.4 },
    scroll: { flexGrow: 0, flexShrink: 1 },
    sheet: { padding: 20, gap: 12 },
  });
