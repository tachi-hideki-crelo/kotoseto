import type { Snapshot, Task } from "@taskroom/shared";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  type FlatListProps,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";

const CONTENT_PADDING = 20;

type Cursor = { completedAt: string; id: string };
export function CompletedTaskHistory({
  snapshot,
  projectId,
  enabled,
  renderTask,
  columns = 1,
  onScroll,
  onContentSizeChange,
  insetTop = 0,
}: {
  snapshot: Snapshot;
  projectId: string | null;
  enabled: boolean;
  renderTask: (task: Task) => ReactNode;
  columns?: 1 | 2;
  onScroll?: FlatListProps<Task>["onScroll"];
  onContentSizeChange?: (width: number, height: number) => void;
  // Room kept above the list for a header laid over it.
  insetTop?: number;
}) {
  const { styles } = useThemedStyles(createStyles);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const loading = useRef(false);
  const first = useCallback(() => {
    const revision = ++request.current;
    loading.current = false;
    setTasks([]);
    setCursor(null);
    setError(null);
    if (!enabled) {
      setBusy(false);
      return;
    }
    loading.current = true;
    setBusy(true);
    void api.tasks
      .history({
        ...(projectId ? { projectId } : {}),
        ...(query ? { query } : {}),
      })
      .then(
        (result) => {
          if (request.current === revision) {
            setTasks(result.tasks);
            setCursor(result.nextCursor);
          }
        },
        (cause: unknown) => {
          if (request.current === revision) setError(errorMessage(cause));
        },
      )
      .finally(() => {
        if (request.current === revision) {
          loading.current = false;
          setBusy(false);
        }
      });
  }, [enabled, projectId, query]);
  useEffect(() => {
    first();
    return () => {
      request.current++;
      loading.current = false;
    };
  }, [first]);
  async function next() {
    if (!enabled || loading.current || !cursor) return;
    const revision = request.current;
    loading.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await api.tasks.history({
        ...(projectId ? { projectId } : {}),
        ...(query ? { query } : {}),
        cursor,
      });
      if (request.current === revision) {
        setTasks((current) => [
          ...new Map(
            [...current, ...result.tasks].map((task) => [task.id, task]),
          ).values(),
        ]);
        setCursor(result.nextCursor);
      }
    } catch (cause) {
      if (request.current === revision) setError(errorMessage(cause));
    } finally {
      if (request.current === revision) {
        loading.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <FlatList
      // FlatList cannot change numColumns in place, so remount on a change.
      key={columns}
      numColumns={columns}
      columnWrapperStyle={columns === 2 ? styles.columns : undefined}
      data={
        enabled
          ? tasks.filter(
              (task) =>
                snapshot.projects.some(
                  (project) => project.id === task.projectId,
                ) &&
                (!projectId || task.projectId === projectId),
            )
          : []
      }
      keyExtractor={(task) => task.id}
      renderItem={({ item }) => (
        <View style={columns === 2 ? styles.column : undefined}>
          {renderTask(item)}
        </View>
      )}
      contentContainerStyle={[
        styles.content,
        { paddingTop: CONTENT_PADDING + insetTop },
      ]}
      onScroll={onScroll}
      onContentSizeChange={onContentSizeChange}
      scrollEventThrottle={16}
      onEndReached={() => {
        if (!error) void next();
      }}
      onEndReachedThreshold={0.3}
      ListHeaderComponent={
        <View style={styles.header}>
          <Text style={styles.title}>過去のタスク</Text>
          <Text style={styles.notice}>
            タスク保存期間は完了から1年間です。1年を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。
          </Text>
          <Text style={styles.hint}>50件ずつ表示</Text>
          <TextInput
            accessibilityLabel="完了履歴を検索"
            placeholder="完了履歴を検索…"
            style={styles.input}
            value={search}
            onChangeText={setSearch}
            maxLength={100}
            editable={enabled}
            returnKeyType="search"
            onSubmitEditing={() => setQuery(search.trim())}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!enabled}
            style={styles.button}
            onPress={() => setQuery(search.trim())}
          >
            <Text style={styles.link}>検索</Text>
          </Pressable>
        </View>
      }
      ListEmptyComponent={
        !busy && !error ? (
          <Text style={styles.hint}>
            {enabled
              ? "完了したタスクはありません。"
              : "過去の履歴はオンラインで確認できます。"}
          </Text>
        ) : undefined
      }
      ListFooterComponent={
        <View style={styles.footer}>
          {busy && <ActivityIndicator accessibilityLabel="読み込み中" />}
          {error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
          {enabled && !busy && (cursor || error) && (
            <Pressable
              accessibilityRole="button"
              style={styles.button}
              onPress={() => (cursor ? void next() : first())}
            >
              <Text style={styles.link}>
                {error ? "再読み込み" : "さらに50件を表示"}
              </Text>
            </Pressable>
          )}
        </View>
      }
    />
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    content: { padding: CONTENT_PADDING, paddingBottom: 90 },
    header: { gap: 12, marginBottom: 16 },
    columns: { justifyContent: "space-between" },
    column: { width: "48.8%" },
    title: { color: colors.foreground, fontSize: 18, fontWeight: "700" },
    notice: {
      color: colors.foreground,
      backgroundColor: colors.secondary,
      borderRadius: 14,
      padding: 14,
      fontSize: 12,
      lineHeight: 20,
    },
    hint: { color: colors.mutedForeground, fontSize: 12, paddingVertical: 4 },
    input: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      color: colors.foreground,
      backgroundColor: colors.card,
      padding: 12,
      minHeight: 44,
    },
    button: {
      minHeight: 44,
      padding: 12,
      backgroundColor: colors.secondary,
      borderRadius: 12,
      alignItems: "center",
    },
    link: { color: colors.primary, fontWeight: "600" },
    footer: { paddingVertical: 14, gap: 12 },
    error: { color: colors.destructive, fontSize: 13 },
  });
