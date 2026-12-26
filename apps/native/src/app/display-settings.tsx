import { type Layout, layoutSchema } from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  SUMMARY_LABELS,
  summaryDescription,
} from "../components/TaskCollectionSheet";
import { api, errorMessage } from "../lib/api";
import { useColumns } from "../lib/columns-context";
import {
  moveSummaryCard,
  summarySettingsOrder,
  toggleSummaryCard,
} from "../lib/display-settings";
import { ipadContentWidth, onIpad } from "../lib/ipad-layout";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

const themes = [
  { value: "system", label: "端末に合わせる" },
  { value: "light", label: "ライト" },
  { value: "dark", label: "ダーク" },
] as const;
const columnOptions = [
  { value: 1, label: "1カラム" },
  { value: 2, label: "2カラム" },
] as const;
const completedOptions = [
  { value: "keep", label: "そのまま表示する" },
  { value: "immediate", label: "完了したら非表示" },
  { value: "7_days", label: "7日後に非表示" },
  { value: "1_month", label: "1か月後に非表示" },
  { value: "3_months", label: "3か月後に非表示" },
] as const;

export default function DisplaySettingsRoute() {
  const { section: requested } = useLocalSearchParams<{ section?: string }>();
  const section =
    requested === "theme" ||
    requested === "completed" ||
    requested === "summary" ||
    requested === "columns"
      ? requested
      : "all";
  const { data, userId, error, authInvalid } = useWorkspace();
  const { styles } = useThemedStyles(createStyles);
  if (!data)
    return (
      <SafeAreaView style={styles.page}>
        <View style={styles.content}>
          <Text style={styles.hint}>
            {authInvalid
              ? "ログインし直してください。"
              : (error ?? "表示設定を読み込んでいます。")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.replace("/")}
            style={styles.back}
          >
            <Text style={styles.link}>ホームへ戻る</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  return (
    <DisplaySettings
      key={userId}
      initial={data.layout}
      initialVersion={data.layoutVersion}
      section={section}
    />
  );
}
function DisplaySettings({
  initial,
  initialVersion,
  section,
}: {
  initial: Layout;
  initialVersion: number;
  section: "theme" | "completed" | "summary" | "columns" | "all";
}) {
  const workspace = useWorkspace(),
    snapshot = workspace.data;
  const { colors, styles } = useThemedStyles(createStyles);
  const columnLayout = useColumns();
  const [draft, setDraft] = useState(initial);
  const [version, setVersion] = useState(initialVersion);
  const [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null),
    [saved, setSaved] = useState(false);
  const pending = useRef<PendingOperation | null>(null),
    lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const disabled = !workspace.editable || busy || conflict;
  function change(patch: Partial<Layout>) {
    setDraft((current) => ({ ...current, ...patch }));
    pending.current = null;
    setError(null);
    setSaved(false);
  }
  async function save() {
    if (disabled || lock.current || !snapshot?.workspace) return;
    const layout = layoutSchema.safeParse({
      ...snapshot.layout,
      ...(section === "theme" || section === "all"
        ? { theme: draft.theme }
        : {}),
      ...(section === "completed" || section === "all"
        ? { completedTaskVisibility: draft.completedTaskVisibility }
        : {}),
      ...(section === "summary" || section === "all"
        ? { summaryCards: draft.summaryCards }
        : {}),
    });
    if (!layout.success) {
      setError("表示設定を確認してください");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(null);
    const fields = {
      workspaceId: snapshot.workspace.id,
      platform: "mobile" as const,
      summaryCardsVersion: 2 as const,
      version,
      layout: layout.data,
    };
    pending.current = operationFor(pending.current, fields, Crypto.randomUUID);
    try {
      const result = await api.layout.save({
        ...fields,
        operationId: pending.current.id,
      });
      if (!mounted.current) return;
      pending.current = null;
      setVersion(result.version);
      setSaved(true);
      const refreshed = await workspace.refresh(true);
      if (!mounted.current) return;
      if (refreshed) {
        lock.current = false;
        setBusy(false);
        if (router.canGoBack()) router.back();
        else router.replace("/settings");
      } else
        setError("設定は保存しました。画面の再読み込みを再試行してください。");
    } catch (cause) {
      if (!mounted.current) return;
      setError(errorMessage(cause));
      if (
        cause &&
        typeof cause === "object" &&
        "code" in cause &&
        cause.code === "CONFLICT"
      )
        setConflict(true);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function reload() {
    setBusy(true);
    try {
      const fresh = await api.snapshot({
        platform: "mobile",
        completedHistory: true,
        summaryCardsVersion: 2,
      });
      if (!mounted.current) return;
      if (fresh.user.id !== workspace.userId)
        throw new Error("ログインし直してください");
      setDraft(fresh.layout);
      setVersion(fresh.layoutVersion);
      setConflict(false);
      setError(null);
      setSaved(false);
      pending.current = null;
      await workspace.refresh(true);
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace("/settings");
          }}
          style={styles.back}
        >
          <Text style={styles.link}>‹ 戻る</Text>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>
          {section === "theme"
            ? "表示テーマ"
            : section === "completed"
              ? "完了したタスクの表示"
              : section === "summary"
                ? "タスクの概要カード"
                : section === "columns"
                  ? "広い画面のカラム数"
                  : onIpad()
                    ? "この端末の表示設定"
                    : "スマホの表示設定"}
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
      >
        {section !== "columns" && (
          <Text style={styles.hint}>
            {onIpad() ? "この端末" : "スマホ"}
            専用の表示設定です。PCのビューや概要カードには反映されません。
          </Text>
        )}
        {(section === "columns" ||
          (section === "all" && columnLayout.wide)) && (
          <>
            <Text style={styles.heading}>広い画面のカラム数</Text>
            <Text style={styles.hint}>
              折りたたみスマホを開いたときや横向きにしたときの表示です。通常のスマホ画面では常に1カラムで表示します。ビューの設定画面で幅を指定したビューは、そちらが優先されます。この端末だけに保存され、すぐに反映されます。
            </Text>
            <View style={styles.options}>
              {columnOptions.map((item) => (
                <Pressable
                  key={item.value}
                  accessibilityRole="radio"
                  accessibilityState={{
                    checked: columnLayout.preference === item.value,
                  }}
                  onPress={() => columnLayout.setPreference(item.value)}
                  style={[
                    styles.option,
                    columnLayout.preference === item.value && styles.selected,
                  ]}
                >
                  <Text style={styles.text}>
                    {columnLayout.preference === item.value ? "✓ " : ""}
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {!columnLayout.wide && (
              <Text style={styles.hint}>
                いまの画面幅では1カラムで表示しています。
              </Text>
            )}
          </>
        )}
        {(section === "theme" || section === "all") && (
          <>
            <Text style={styles.heading}>表示テーマ</Text>
            <View style={styles.options}>
              {themes.map((item) => (
                <Pressable
                  key={item.value}
                  accessibilityRole="radio"
                  accessibilityState={{
                    checked: draft.theme === item.value,
                    disabled,
                  }}
                  disabled={disabled}
                  onPress={() => change({ theme: item.value })}
                  style={[
                    styles.option,
                    draft.theme === item.value && styles.selected,
                    disabled && styles.disabled,
                  ]}
                >
                  <Text style={styles.text}>
                    {draft.theme === item.value ? "✓ " : ""}
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </>
        )}
        {(section === "completed" || section === "all") && (
          <>
            <Text style={styles.heading}>完了したタスクの表示</Text>
            {completedOptions.map((item) => (
              <Pressable
                key={item.value}
                accessibilityRole="radio"
                accessibilityState={{
                  checked: draft.completedTaskVisibility === item.value,
                  disabled,
                }}
                disabled={disabled}
                onPress={() => change({ completedTaskVisibility: item.value })}
                style={[
                  styles.option,
                  draft.completedTaskVisibility === item.value &&
                    styles.selected,
                  disabled && styles.disabled,
                ]}
              >
                <Text style={styles.text}>
                  {draft.completedTaskVisibility === item.value ? "✓ " : ""}
                  {item.label}
                </Text>
              </Pressable>
            ))}
            <Text style={styles.hint}>
              この画面からの非表示は、タスクの共有データを削除しません。「過去のタスク」で確認できます。
            </Text>
          </>
        )}
        {(section === "summary" || section === "all") && (
          <>
            <Text style={styles.heading}>タスクの概要カード</Text>
            <Text style={styles.hint}>
              表示するカードにチェックを入れ、↑ ↓
              で順番を変更できます。カードをタップすると詳細が開きます。
            </Text>
            {summarySettingsOrder(draft.summaryCards).map((card) => {
              const index = draft.summaryCards.indexOf(card),
                selected = index >= 0;
              return (
                <View key={card} style={styles.cardRow}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={SUMMARY_LABELS[card]}
                    accessibilityState={{ checked: selected, disabled }}
                    disabled={disabled}
                    onPress={() =>
                      change({
                        summaryCards: toggleSummaryCard(
                          draft.summaryCards,
                          card,
                        ),
                      })
                    }
                    style={[styles.check, disabled && styles.disabled]}
                  >
                    <Text style={styles.text}>
                      {selected ? "☑" : "□"} {SUMMARY_LABELS[card]}
                    </Text>
                    <Text style={styles.hint}>
                      {summaryDescription(card, snapshot?.plan)}
                    </Text>
                  </Pressable>
                  {selected && (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${SUMMARY_LABELS[card]}を前へ移動`}
                        disabled={disabled || index === 0}
                        onPress={() =>
                          change({
                            summaryCards: moveSummaryCard(
                              draft.summaryCards,
                              card,
                              -1,
                            ),
                          })
                        }
                        style={[
                          styles.arrow,
                          (disabled || index === 0) && styles.disabled,
                        ]}
                      >
                        <Text style={styles.link}>↑</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${SUMMARY_LABELS[card]}を後へ移動`}
                        disabled={
                          disabled || index === draft.summaryCards.length - 1
                        }
                        onPress={() =>
                          change({
                            summaryCards: moveSummaryCard(
                              draft.summaryCards,
                              card,
                              1,
                            ),
                          })
                        }
                        style={[
                          styles.arrow,
                          (disabled ||
                            index === draft.summaryCards.length - 1) &&
                            styles.disabled,
                        ]}
                      >
                        <Text style={styles.link}>↓</Text>
                      </Pressable>
                    </>
                  )}
                </View>
              );
            })}
            {!draft.summaryCards.length && (
              <Text style={styles.hint}>
                概要カードをすべて非表示にします。
              </Text>
            )}
          </>
        )}
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {(conflict || saved) && (
          <Pressable
            accessibilityRole="button"
            disabled={busy || !workspace.online}
            onPress={() => void reload()}
            style={styles.option}
          >
            <Text style={styles.link}>最新の設定を読み込む</Text>
          </Pressable>
        )}
        {section !== "columns" && (
          <Pressable
            accessibilityRole="button"
            disabled={disabled || saved}
            onPress={() => void save()}
            style={[styles.save, (disabled || saved) && styles.disabled]}
          >
            {busy ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <Text style={styles.saveText}>
                {saved ? "保存しました" : "設定を保存"}
              </Text>
            )}
          </Pressable>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: "row",
      alignItems: "center",
      padding: 16,
      gap: 12,
    },
    back: { padding: 8 },
    title: { fontSize: 19, fontWeight: "700", color: colors.foreground },
    content: { padding: 20, gap: 12, paddingBottom: 40 },
    heading: {
      color: colors.foreground,
      fontSize: 16,
      fontWeight: "700",
      marginTop: 16,
    },
    hint: { color: colors.mutedForeground, fontSize: 13, lineHeight: 20 },
    options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    option: {
      padding: 14,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    selected: { backgroundColor: colors.accent, borderColor: colors.primary },
    text: { color: colors.foreground, fontSize: 15 },
    link: { color: colors.primary, fontSize: 16 },
    cardRow: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 8,
    },
    check: { flex: 1, minHeight: 52, justifyContent: "center", padding: 8 },
    arrow: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    disabled: { opacity: 0.45 },
    error: { color: colors.destructive, lineHeight: 22 },
    save: {
      backgroundColor: colors.primary,
      borderRadius: 14,
      padding: 16,
      alignItems: "center",
      marginTop: 12,
    },
    saveText: {
      color: colors.primaryForeground,
      fontSize: 16,
      fontWeight: "700",
    },
  });
