import {
  DEFAULT_LAYOUT,
  layoutSchema,
  PRIORITY_LABELS,
  STATUS_LABELS,
  type ViewConfig,
  type ViewScope,
  viewForScope,
  viewSelections,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import {
  type ErrorBoundaryProps,
  router,
  useLocalSearchParams,
} from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { api, errorMessage } from "../../lib/api";
import { viewColumnOverride } from "../../lib/columns";
import { useColumns } from "../../lib/columns-context";
import { ipadContentWidth, onIpad } from "../../lib/ipad-layout";
import {
  useKeyboardSafeEdges,
  useRevealFocusedInput,
} from "../../lib/keyboard-safe-area";
import { operationFor, type PendingOperation } from "../../lib/operation";
import { type AppColors, useThemedStyles } from "../../lib/theme";
import { ViewSave } from "../../lib/view-save";
import { useWorkspace } from "../../lib/workspace";

type ChoiceValue = string | number | null;

export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  const { styles } = useThemedStyles(createStyles);
  useEffect(() => {
    console.error(JSON.stringify({ event: "view_editor_render_failed" }));
  }, []);
  return (
    <SafeAreaView style={styles.center}>
      <Text style={styles.error}>設定画面を表示できませんでした。</Text>
      <Pressable accessibilityRole="button" onPress={() => void retry()}>
        <Text style={styles.link}>もう一度読み込む</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => router.replace("/")}>
        <Text style={styles.link}>ホームに戻る</Text>
      </Pressable>
    </SafeAreaView>
  );
}
function MultiChoice<T extends string>({
  label,
  values,
  options,
  onChange,
  disabled,
}: {
  label: string;
  values: T[];
  options: { value: T; label: string }[];
  onChange: (values: T[]) => void;
  disabled: boolean;
}) {
  const { styles } = useThemedStyles(createStyles);
  return (
    <View style={disabled ? styles.disabled : undefined}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.options}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: values.length === 0, disabled }}
          disabled={disabled}
          onPress={() => onChange([])}
          style={[styles.option, !values.length && styles.selected]}
        >
          <Text
            style={!values.length ? styles.selectedText : styles.optionText}
          >
            すべて
          </Text>
        </Pressable>
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="checkbox"
            accessibilityLabel={option.label}
            accessibilityState={{
              checked: values.includes(option.value),
              disabled,
            }}
            disabled={disabled}
            onPress={() =>
              onChange(
                values.includes(option.value)
                  ? values.filter((value) => value !== option.value)
                  : [...values, option.value],
              )
            }
            style={[
              styles.option,
              values.includes(option.value) && styles.selected,
            ]}
          >
            <Text
              style={
                values.includes(option.value)
                  ? styles.selectedText
                  : styles.optionText
              }
            >
              {values.includes(option.value) ? "✓ " : ""}
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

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
  const { id, projectId, mine } = useLocalSearchParams<{
    id: string;
    projectId?: string;
    mine?: string;
  }>();
  const workspace = useWorkspace();
  const snapshot = workspace.data;
  if (!snapshot)
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.note}>ページ設定を読み込んでいます。</Text>
      </SafeAreaView>
    );
  const existing = snapshot.layout.views.find((view) => view.id === id);
  const scope: ViewScope = {
    projectId: snapshot.projects.some((project) => project.id === projectId)
      ? projectId
      : null,
    mine: mine === "true",
  };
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
      key={`${snapshot.user.id}:${id}:${scope.projectId ?? "all"}:${scope.mine}`}
      id={id}
      initial={existing ?? null}
      scope={scope}
    />
  );
}

function ViewEditor({
  id,
  initial,
  scope,
}: {
  id: string;
  initial: ViewConfig | null;
  scope: ViewScope;
}) {
  const { styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const { wide, viewColumns, setViewColumns } = useColumns();
  const snapshot = workspace.data;
  const [draft, setDraft] = useState<ViewConfig>(
    () =>
      initial ?? {
        ...DEFAULT_LAYOUT.views[0],
        id: Crypto.randomUUID(),
        title: "新しいビュー",
        width: 1,
        projectId: scope.projectId ?? null,
      },
  );
  const [baseVersion, setBaseVersion] = useState(snapshot?.layoutVersion ?? 0);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [awaitingRefresh, setAwaitingRefresh] = useState(false);
  const [saveController] = useState(() => new ViewSave());
  const navigated = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const pending = useRef<PendingOperation | null>(null);
  const pendingDelete = useRef<PendingOperation | null>(null);
  const form = useRef<ScrollViewInstance>(null);
  const safeEdges = useKeyboardSafeEdges();
  const formContent = useRevealFocusedInput(form);

  function change<K extends keyof ViewConfig>(key: K, value: ViewConfig[K]) {
    setDraft((current) => ({
      ...current,
      [key]: value,
      ...(key === "projectIds" ? { projectId: null } : {}),
      ...(key === "statuses" ? { status: "all" as const } : {}),
      ...(key === "assignees" ? { assignee: "all" as const } : {}),
      ...(key === "priorities" ? { priority: "all" as const } : {}),
      ...(key === "periods" ? { period: "all" as const } : {}),
    }));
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
    if (
      !snapshot?.workspace ||
      (saveController.saved
        ? !workspace.online || workspace.authInvalid
        : !workspace.editable) ||
      saveController.busy ||
      busy ||
      navigated.current ||
      conflict
    )
      return;
    const value = {
      workspaceId: snapshot.workspace.id,
      version: baseVersion,
      layout: {
        ...snapshot.layout,
        views: saveController.saved
          ? snapshot.layout.views
          : id === "new" &&
              !snapshot.layout.views.some((view) => view.id === draft.id)
            ? [...snapshot.layout.views, draft]
            : snapshot.layout.views.map((view) =>
                view.id === (id === "new" ? draft.id : id) ? draft : view,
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
      const refreshed = await saveController.run({
        write: async () => {
          pending.current = operationFor(
            pending.current,
            value,
            Crypto.randomUUID,
          );
          const result = await api.layout.save({
            ...value,
            platform: "mobile",
            summaryCardsVersion: 2,
            layout: parsed.data,
            operationId: pending.current.id,
          });
          pending.current = null;
          if (mounted.current) {
            setBaseVersion(result.version);
            setAwaitingRefresh(true);
          }
        },
        refresh: () => workspace.refresh(true),
        settled: () => {
          if (mounted.current) setBusy(false);
        },
        leave: () => {
          if (!mounted.current || navigated.current) return;
          navigated.current = true;
          if (router.canGoBack()) router.back();
          else
            router.replace({
              pathname: "/",
              params: { project: scope.projectId ?? undefined },
            });
        },
      });
      if (refreshed === false && mounted.current)
        setError(
          "設定は保存しましたが、最新の表示を読み込めませんでした。もう一度読み込んでください。",
        );
    } catch (cause) {
      if (!mounted.current) return;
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
        platform: "mobile",
        summaryCardsVersion: 2,
        operationId: pendingDelete.current.id,
      });
      pendingDelete.current = null;
      // The view is gone, so drop its device-only width as well.
      setViewColumns(id, null);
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

  const selected = viewSelections(viewForScope(draft, scope));
  return (
    <SafeAreaView style={styles.page} edges={safeEdges}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" onPress={() => router.back()}>
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text style={styles.heading}>
          {id === "new" ? "ビューを追加" : "ビューの設定"}
        </Text>
        <View style={{ width: 35 }} />
      </View>
      <ScrollView
        ref={form}
        innerViewRef={formContent}
        contentContainerStyle={[styles.form, ipadContentWidth(720)]}
      >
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
          editable={
            workspace.editable && !busy && !conflict && !awaitingRefresh
          }
        />
        <Choice
          label="表示形式"
          value={draft.type}
          options={[
            { value: "list", label: "一覧" },
            { value: "calendar", label: "カレンダー" },
            { value: "board", label: "ボード" },
            { value: "timeline", label: "タイムライン" },
          ]}
          onChange={(value) => change("type", value)}
          disabled={!workspace.editable || busy || conflict || awaitingRefresh}
        />
        <MultiChoice
          label="プロジェクト"
          values={selected.projectIds}
          options={[
            ...snapshot.projects.map((project) => ({
              value: project.id,
              label: `${project.emoji ? `${project.emoji} ` : ""}${project.name}`,
            })),
          ]}
          onChange={(value) => change("projectIds", value)}
          disabled={
            !workspace.editable ||
            busy ||
            conflict ||
            awaitingRefresh ||
            Boolean(scope.projectId)
          }
        />
        <MultiChoice
          label="ステータス"
          values={selected.statuses}
          options={[
            ...Object.entries(STATUS_LABELS).map(([value, label]) => ({
              value: value as Exclude<ViewConfig["status"], "all">,
              label,
            })),
          ]}
          onChange={(value) => change("statuses", value)}
          disabled={!workspace.editable || busy || conflict || awaitingRefresh}
        />
        <MultiChoice
          label="担当者"
          values={selected.assignees}
          options={[
            { value: "me", label: "自分" },
            { value: "unassigned", label: "未割り当て" },
            ...[
              ...new Map(
                snapshot.people.map((person) => [person.id, person]),
              ).values(),
            ].map((person) => ({
              value: `user:${person.id}`,
              label: person.name,
            })),
          ]}
          onChange={(value) => change("assignees", value)}
          disabled={
            !workspace.editable ||
            busy ||
            conflict ||
            awaitingRefresh ||
            scope.mine === true
          }
        />
        <MultiChoice
          label="優先度"
          values={selected.priorities}
          options={[
            ...Object.entries(PRIORITY_LABELS).map(([value, label]) => ({
              value: value as Exclude<ViewConfig["priority"], "all">,
              label,
            })),
          ]}
          onChange={(value) => change("priorities", value)}
          disabled={!workspace.editable || busy || conflict || awaitingRefresh}
        />
        <MultiChoice
          label="期限の範囲"
          values={selected.periods}
          options={[
            { value: "today", label: "今日" },
            { value: "week", label: "今日から7日間" },
            { value: "overdue", label: "期限超過" },
            { value: "none", label: "未設定" },
          ]}
          onChange={(value) => change("periods", value)}
          disabled={!workspace.editable || busy || conflict || awaitingRefresh}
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
          disabled={!workspace.editable || busy || conflict || awaitingRefresh}
        />
        {wide && id !== "new" && (
          <>
            <Choice
              label="広い画面での幅（この端末のみ）"
              value={viewColumnOverride(viewColumns, id) ?? null}
              options={[
                { value: null, label: "全体の設定に従う" },
                { value: 1, label: "全幅（1カラム）" },
                { value: 2, label: "半幅（2カラム）" },
              ]}
              onChange={(value) => setViewColumns(id, value)}
              disabled={false}
            />
            <Text style={styles.note}>
              この設定は保存ボタンを押さなくてもすぐ反映され、この端末にだけ保存されます。
            </Text>
          </>
        )}
        <Text style={styles.note}>
          {onIpad()
            ? "ビューの並びと設定はこの端末専用です。PCの設定には反映されません。"
            : "ビューの並びと設定はスマホ専用です。PCの設定には反映されません。スマホでは縦に並びます。"}
        </Text>
        {error && <Text style={styles.error}>{error}</Text>}
        <Pressable
          accessibilityRole="button"
          disabled={
            (awaitingRefresh
              ? !workspace.online || workspace.authInvalid
              : !workspace.editable) ||
            busy ||
            conflict
          }
          onPress={() => void save()}
          style={[
            styles.save,
            ((awaitingRefresh
              ? !workspace.online || workspace.authInvalid
              : !workspace.editable) ||
              busy ||
              conflict) &&
              styles.disabled,
          ]}
        >
          <Text style={styles.saveText}>
            {busy
              ? "保存中…"
              : awaitingRefresh
                ? "最新の表示を読み込む"
                : "設定を保存"}
          </Text>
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
