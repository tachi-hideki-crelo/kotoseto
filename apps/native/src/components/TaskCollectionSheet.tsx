import {
  type Plan,
  retentionDescription,
  type SummaryCard,
  type Task,
  type ViewConfig,
} from "@taskroom/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { ModalSheet } from "./ModalSheet";
import { TaskItem } from "./TaskItem";

export const SUMMARY_LABELS: Record<SummaryCard, string> = {
  all: "すべてのタスク",
  today: "今日が期限",
  upcoming: "３日以内",
  overdue: "期限切れ",
  completed: "完了したタスク",
  progress: "チームの進捗",
  todo: "未着手",
  in_progress: "進行中",
};
const SUMMARY_DESCRIPTIONS: Record<SummaryCard, string> = {
  all: "完了したものを含むタスクの総数。",
  completed: "完了したタスクの数。",
  today: "今日が期限の未完了タスク",
  upcoming: "明日〜3日後が期限の未完了タスク。今日が期限のものは含みません。",
  overdue: "期限が過ぎている未完了タスク",
  todo: "ステータスが未着手のタスク",
  in_progress: "ステータスが進行中のタスク",
  progress: "タスク全体に対する完了したタスクの割合",
};
// Cards that count completed tasks also say how long those are kept.
export function summaryDescription(
  card: SummaryCard,
  plan: Plan | undefined,
): string {
  const description = SUMMARY_DESCRIPTIONS[card];
  return card === "all" || card === "completed"
    ? `${description}${retentionDescription(plan)}`
    : description;
}
type Cursor = { updatedAt: string; id: string };
export function TaskCollectionSheet({
  card,
  date,
  view,
  projectId,
  onClose,
  onAdd,
}: {
  card?: SummaryCard;
  date?: string;
  view?: ViewConfig;
  projectId?: string;
  onClose: () => void;
  onAdd?: () => void;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const title = card
    ? SUMMARY_LABELS[card]
    : `${date?.replaceAll("-", "/")}のタスク`;
  const allowed = workspace.data?.projects
    .map((project) => project.id)
    .sort()
    .join(",");
  const fetchPage = useCallback(
    async (after?: Cursor) => {
      if (!workspace.online || workspace.authInvalid || !workspace.userId)
        return;
      const sequence = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const result = card
          ? await api.tasks.summaryDetails({
              card,
              mine: false,
              projectId,
              cursor: after,
            })
          : await api.tasks.forDay({
              date: date ?? "",
              view,
              mine: false,
              projectId,
              cursor: after,
            });
        if (sequence !== generation.current) return;
        setTasks((current) =>
          after
            ? [
                ...new Map(
                  [...current, ...result.tasks].map((task) => [task.id, task]),
                ).values(),
              ]
            : result.tasks,
        );
        setCursor(result.nextCursor);
        setTotal(result.total);
      } catch (cause) {
        if (sequence === generation.current) setError(errorMessage(cause));
      } finally {
        if (sequence === generation.current) setLoading(false);
      }
    },
    [
      card,
      date,
      view,
      projectId,
      workspace.online,
      workspace.authInvalid,
      workspace.userId,
    ],
  );
  const serverTime = workspace.data?.serverTime;
  useEffect(() => {
    if (!allowed || !serverTime) return;
    void fetchPage();
    return () => {
      generation.current++;
    };
  }, [fetchPage, allowed, serverTime]);
  return (
    <ModalSheet visible title={title} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.body}>
        {card && (
          <Text style={styles.note}>
            {summaryDescription(card, workspace.data?.plan)}
          </Text>
        )}
        {total !== null && <Text style={styles.note}>{total}件</Text>}
        {onAdd && (
          <Pressable
            accessibilityRole="button"
            style={styles.add}
            disabled={!workspace.editable}
            onPress={onAdd}
          >
            <Text style={styles.addText}>＋ この日にタスクを追加</Text>
          </Pressable>
        )}
        {!workspace.online && (
          <Text style={styles.error}>
            インターネットに接続するとタスクを表示できます。
          </Text>
        )}
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {!workspace.authInvalid &&
          tasks
            .filter((task) =>
              workspace.data?.projects.some(
                (project) => project.id === task.projectId,
              ),
            )
            .map((task) => (
              <TaskItem
                key={task.id}
                task={task}
                onOpen={onClose}
                projectColor={
                  workspace.data?.projects.find(
                    (project) => project.id === task.projectId,
                  )?.color ?? "#62866b"
                }
              />
            ))}
        {!tasks.length && !loading && !error && workspace.online && (
          <Text style={styles.note}>該当するタスクはありません。</Text>
        )}
        {loading && <ActivityIndicator color={colors.primary} />}
        {(cursor || error) && (
          <Pressable
            accessibilityRole="button"
            disabled={loading || !workspace.online}
            onPress={() =>
              void fetchPage(error ? undefined : (cursor ?? undefined))
            }
          >
            <Text style={styles.action}>
              {error ? "再読み込み" : "さらに表示"}
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </ModalSheet>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    body: { padding: 16, gap: 9 },
    note: { color: colors.mutedForeground, fontSize: 13 },
    error: { color: colors.destructive, fontSize: 13 },
    action: { color: colors.primary, padding: 14, textAlign: "center" },
    add: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      padding: 14,
      marginBottom: 9,
    },
    addText: {
      color: colors.primaryForeground,
      fontWeight: "700",
      textAlign: "center",
    },
  });
