import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type Status,
  type Task,
  tokyoDate,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { api, errorMessage } from "../lib/api";
import type { DragItem } from "../lib/mobile-drag";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { Avatar } from "./Avatar";
import { DescriptionMark } from "./DescriptionMark";
import { DragHandle } from "./MobileDrag";

export function TaskItem({
  task,
  projectColor,
  card = false,
  onOpen,
  dragItem,
  interactionDisabled = false,
}: {
  task: Task;
  projectColor: string;
  card?: boolean;
  onOpen?: () => void;
  dragItem?: DragItem;
  interactionDisabled?: boolean;
}) {
  const { colors, styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{
    status: Status;
    version: number;
  } | null>(null);
  // Shown from the tap until the write settles, so the box changes at once
  // instead of after the save and the refresh that follows it.
  const [optimistic, setOptimistic] = useState<Status | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const confirmed =
    saved && saved.version > task.version ? { ...task, ...saved } : task;
  const latest = optimistic ? { ...confirmed, status: optimistic } : confirmed;
  const project = workspace.data?.projects.find(
    (item) => item.id === task.projectId,
  );
  // 未着手・優先度なし・期限なしは表示しない。設定されているものだけを並べる。
  const meta = [
    latest.status !== "todo" ? STATUS_LABELS[latest.status] : "",
    task.dueDate || task.dueAt
      ? `期限 ${task.dueDate ?? tokyoDate(task.dueAt ?? "")}`
      : "",
    task.priority !== "none" ? `優先度 ${PRIORITY_LABELS[task.priority]}` : "",
  ].filter(Boolean);
  async function toggle() {
    if (!workspace.editable || busy || interactionDisabled) return;
    const status: Status = confirmed.status === "done" ? "todo" : "done";
    const input = { id: task.id, version: confirmed.version, status };
    setOptimistic(status);
    setBusy(true);
    setError(null);
    try {
      pending.current = operationFor(pending.current, input, Crypto.randomUUID);
      const result = await api.tasks.setStatus({
        ...input,
        operationId: pending.current.id,
      });
      setSaved({ status, version: result.version });
      pending.current = null;
      await workspace.refresh(true);
    } catch (cause) {
      setError(errorMessage(cause));
      await workspace.refresh(true);
    } finally {
      setOptimistic(null);
      setBusy(false);
    }
  }
  return (
    <View
      style={[
        styles.task,
        card && styles.card,
        { borderLeftColor: projectColor, backgroundColor: `${projectColor}12` },
      ]}
    >
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{
          checked: latest.status === "done",
          disabled: !workspace.editable || busy || interactionDisabled,
        }}
        accessibilityLabel={`${task.title}を${latest.status === "done" ? "未着手に戻す" : "完了にする"}`}
        style={styles.checkTarget}
        disabled={!workspace.editable || busy || interactionDisabled}
        onPress={() => void toggle()}
      >
        <View
          style={[
            styles.check,
            latest.status === "done" && {
              backgroundColor: colors.success,
              borderColor: colors.success,
            },
          ]}
        >
          {latest.status === "done" && <Text style={styles.tick}>✓</Text>}
        </View>
      </Pressable>
      <DragHandle
        item={
          dragItem ?? {
            key: task.id,
            kind: "task",
            id: task.id,
            scope: "",
            label: task.title,
          }
        }
        enabled={
          Boolean(dragItem) &&
          workspace.editable &&
          !busy &&
          !interactionDisabled
        }
        disabled={interactionDisabled}
        accessibilityRole="button"
        accessibilityLabel={`${task.title}の詳細を開く`}
        style={styles.content}
        onPress={() => {
          onOpen?.();
          router.push({ pathname: "/task/[id]", params: { id: task.id } });
        }}
      >
        <View style={{ flex: 1 }}>
          {project && (
            <Text
              style={[
                styles.project,
                {
                  borderColor: projectColor,
                  backgroundColor: `${projectColor}24`,
                },
              ]}
            >
              {project.emoji ? `${project.emoji} ` : ""}
              {project.name}
            </Text>
          )}
          <View style={styles.titleRow}>
            <Text
              style={[
                styles.title,
                styles.titleText,
                latest.status === "done" && styles.done,
              ]}
            >
              {task.title}
            </Text>
            <DescriptionMark task={task} />
          </View>
          {card && Boolean(task.description) && (
            <Text style={styles.description} numberOfLines={2}>
              {task.description}
            </Text>
          )}
          {meta.length > 0 && (
            <Text style={styles.meta}>{meta.join(" · ")}</Text>
          )}
          {error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
        </View>
        <Avatar
          person={workspace.data?.people.find(
            (person) =>
              person.id === task.assigneeId &&
              person.projectId === task.projectId,
          )}
          size={28}
        />
        <Text style={styles.chevron}>›</Text>
      </DragHandle>
    </View>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    task: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderLeftWidth: 5,
      borderRadius: 16,
      padding: 8,
      marginBottom: 9,
    },
    card: { minHeight: 110, paddingVertical: 14 },
    titleRow: { flexDirection: "row", alignItems: "center" },
    titleText: { flexShrink: 1 },
    content: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
      minHeight: 44,
      paddingVertical: 4,
    },
    checkTarget: {
      width: 44,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    check: {
      width: 24,
      height: 24,
      borderRadius: 7,
      borderWidth: 1.5,
      borderColor: colors.input,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
    },
    tick: { color: colors.card, fontWeight: "700" },
    project: {
      alignSelf: "flex-start",
      color: colors.foreground,
      fontSize: 11,
      fontWeight: "600",
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 7,
      borderWidth: 1,
      marginBottom: 5,
    },
    title: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    done: { textDecorationLine: "line-through", color: colors.mutedForeground },
    description: { color: colors.mutedForeground, fontSize: 12, marginTop: 7 },
    meta: { color: colors.mutedForeground, fontSize: 11, marginTop: 5 },
    chevron: { color: colors.mutedForeground, fontSize: 24 },
    error: { color: colors.destructive, fontSize: 12, marginTop: 5 },
  });
