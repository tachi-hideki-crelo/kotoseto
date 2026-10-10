import {
  DEFAULT_LAYOUT,
  layoutSchema,
  PRIORITY_LABELS,
  STATUS_LABELS,
  type ViewConfig,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api, errorMessage } from "../../lib/api";
import { operationFor, type PendingOperation } from "../../lib/operation";
import { type AppColors, useThemedStyles } from "../../lib/theme";
import { useWorkspace } from "../../lib/workspace";

type ChoiceValue = string | number | null;

function Choice<T extends ChoiceValue>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled: boolean;
}) {
  const { styles } = useThemedStyles(createStyles);
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.options}>
        {options.map((item) => (
          <Pressable
            key={String(item.value)}
            accessibilityRole="button"
            disabled={disabled}
            onPress={() => onChange(item.value)}
            style={[styles.option, value === item.value && styles.selected]}
          >
            <Text
              style={
                value === item.value ? styles.selectedText : styles.optionText
              }
            >
              {item.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export default function ViewEditorRoute() {
  const { styles } = useThemedStyles(createStyles);
  const { id } = useLocalSearchParams<{ id: string }>();
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  if (!snapshot)
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.note}>ページ設定を読み込んでいます。</Text>
      </SafeAreaView>
    );
  const existing = snapshot.layout.views.find((view) => view.id === id);
  if (id !== "new" && !existing)
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.error}>このビューを開けませんでした。</Text>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.link}>戻る</Text>
        </Pressable>
      </SafeAreaView>
    );
  return (
    <ViewEditor
      key={`${snapshot.user.id}:${id}`}
      id={id}
      initial={existing ?? null}
    />
  );
}

function ViewEditor({
  id,
  initial,
}: {
  id: string;
  initial: ViewConfig | null;
}) {
  const { styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  const [draft, setDraft] = useState<ViewConfig>(
    initial ?? {
      ...DEFAULT_LAYOUT.views[0],
      id: Crypto.randomUUID(),
      title: "新しいビュー",
      width: 1,
    },
  );
  const [baseVersion, setBaseVersion] = useState(snapshot?.layoutVersion ?? 0);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const pendingDelete = useRef<PendingOperation | null>(null);

  function change<K extends keyof ViewConfig>(key: K, value: ViewConfig[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    pending.current = null;
    pendingDelete.current = null;
  }

  function loadLatest() {
    if (!snapshot) return;
    const latest = snapshot.layout.views.find((view) => view.id === id);
    if (id !== "new" && !latest) {
      setError("別の端末でこのビューが削除されました。");
      return;
    }
    if (latest) setDraft(latest);
    setBaseVersion(snapshot.layoutVersion);
    setConflict(false);
    setError(null);
    pending.current = null;
  }

  async function save() {
    if (!snapshot?.workspace || !workspace.editable || busy || conflict) return;
    const value = {
      workspaceId: snapshot.workspace.id,
      version: baseVersion,
      layout: {
        ...snapshot.layout,
        views:
          id === "new"
            ? [...snapshot.layout.views, draft]
            : snapshot.layout.views.map((view) =>
                view.id === id ? draft : view,
              ),
      },
    };
    const parsed = layoutSchema.safeParse(value.layout);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "設定を確認してください");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      pending.current = operationFor(pending.current, value, Crypto.randomUUID);
      await api.layout.save({
        ...value,
        layout: parsed.data,
        operationId: pending.current.id,
      });
      pending.current = null;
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
          "別の端末でページ設定が更新されました。入力は保持しています。最新の設定を確認してください。",
        );
        await workspace.refresh(true);
      } else setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function confirmDelete() {
    if (
      !snapshot?.workspace ||
      snapshot.layout.views.length <= 1 ||
      !workspace.editable ||
      conflict
    )
      return;
    Alert.alert(
      "ビューを削除",
      `「${draft.title}」をページから削除しますか？`,
      [
        { text: "キャンセル", style: "cancel" },
        { text: "削除", style: "destructive", onPress: () => void remove() },
      ],
    );
  }

  async function remove() {
    if (!snapshot?.workspace || busy || !workspace.editable || conflict) return;
    setBusy(true);
    try {
      const layout = {
        ...snapshot.layout,
        views: snapshot.layout.views.filter((view) => view.id !== id),
      };
      const input = {
        workspaceId: snapshot.workspace.id,
        layout,
        version: baseVersion,
      };
      pendingDelete.current = operationFor(
        pendingDelete.current,
        input,
        Crypto.randomUUID,
      );
      await api.layout.save({
        ...input,
        operationId: pendingDelete.current.id,
      });
      pendingDelete.current = null;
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
          "別の端末でページ設定が更新されました。最新の設定を確認してください。",
        );
      } else setError(errorMessage(cause));
      await workspace.refresh(true);
    } finally {
      setBusy(false);
    }
  }

  if (!snapshot)
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.note}>ページ設定を読み込んでいます。</Text>
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {id === "new" ? "ビューを追加" : "ビューの設定"}
        </Text>
        <View style={{ width: 35 }} />
      </View>
      <ScrollView contentContainerStyle={styles.form}>
        {conflict && (
          <Pressable
            style={styles.conflictButton}
            onPress={loadLatest}
            accessibilityRole="button"
          >
            <Text style={styles.link}>最新の設定を読み込む</Text>
          </Pressable>
        )}
        <Text style={styles.label}>ビューの名前</Text>
        <TextInput
          style={styles.input}
          value={draft.title}
          onChangeText={(value) => change("title", value)}
          maxLength={80}
          editable={workspace.editable}
        />
        <Choice
          label="表示形式"
          value={draft.type}
          options={[
            { value: "list", label: "一覧" },
            { value: "calendar", label: "カレンダー" },
            { value: "board", label: "ボード" },
            { value: "cards", label: "カード" },
          ]}
          onChange={(value) => change("type", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="プロジェクト"
          value={draft.projectId}
          options={[
            { value: null, label: "すべて" },
            ...snapshot.projects.map((project) => ({
              value: project.id,
              label: project.name,
            })),
          ]}
          onChange={(value) => change("projectId", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="ステータス"
          value={draft.status}
          options={[
            { value: "all", label: "すべて" },
            ...Object.entries(STATUS_LABELS).map(([value, label]) => ({
              value: value as ViewConfig["status"],
              label,
            })),
          ]}
          onChange={(value) => change("status", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="担当者"
          value={draft.assignee}
          options={[
            { value: "all", label: "全員" },
            { value: "me", label: "自分" },
            { value: "unassigned", label: "未割り当て" },
          ]}
          onChange={(value) => change("assignee", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="優先度"
          value={draft.priority}
          options={[
            { value: "all", label: "すべて" },
            ...Object.entries(PRIORITY_LABELS).map(([value, label]) => ({
              value: value as ViewConfig["priority"],
              label,
            })),
          ]}
          onChange={(value) => change("priority", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="期限の範囲"
          value={draft.period}
          options={[
            { value: "all", label: "すべて" },
            { value: "today", label: "今日" },
            { value: "week", label: "今日から7日間" },
            { value: "overdue", label: "期限超過" },
          ]}
          onChange={(value) => change("period", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="並び順"
          value={draft.sort}
          options={[
            { value: "due", label: "期限が近い順" },
            { value: "priority", label: "優先度が高い順" },
            { value: "updated", label: "更新が新しい順" },
          ]}
          onChange={(value) => change("sort", value)}
          disabled={!workspace.editable}
        />
        <Choice
          label="PCでの横幅"
          value={draft.width}
          options={[
            { value: 1, label: "1列" },
            { value: 2, label: "2列" },
            { value: 3, label: "全幅" },
          ]}
          onChange={(value) => change("width", value)}
          disabled={!workspace.editable}
        />
        <Text style={styles.note}>
          この設定はWeb版とほかの端末にも同期されます。スマホでは縦に並びます。
        </Text>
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
          <Text style={styles.saveText}>{busy ? "保存中…" : "設定を保存"}</Text>
        </Pressable>
        {id !== "new" && snapshot.layout.views.length > 1 && (
          <Pressable
            accessibilityRole="button"
            disabled={!workspace.editable || busy || conflict}
            onPress={confirmDelete}
            style={styles.delete}
          >
            <Text style={styles.deleteText}>ビューを削除</Text>
          </Pressable>
        )}
      </ScrollView>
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
    link: { color: colors.primary, fontSize: 13, fontWeight: "700" },
    form: { padding: 20, paddingBottom: 50 },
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
      marginTop: 14,
    },
    error: { color: colors.destructive, marginTop: 16, fontSize: 13 },
    conflictButton: {
      padding: 12,
      borderWidth: 1,
      borderColor: colors.primary,
      borderRadius: 8,
      backgroundColor: colors.secondary,
    },
    save: {
      backgroundColor: colors.primary,
      borderRadius: 14,
      alignItems: "center",
      padding: 15,
      marginTop: 28,
    },
    saveText: {
      color: colors.primaryForeground,
      fontSize: 14,
      fontWeight: "700",
    },
    delete: { alignItems: "center", padding: 15, marginTop: 12 },
    deleteText: { color: colors.destructive, fontSize: 13, fontWeight: "700" },
    disabled: { opacity: 0.45 },
  });
