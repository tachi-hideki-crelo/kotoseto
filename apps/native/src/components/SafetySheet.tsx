import {
  REPORT_REASON_LABELS,
  REPORT_REASONS,
  type ReportReason,
  type Snapshot,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { useRef, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewInstance,
} from "react-native";
import { api, errorMessage } from "../lib/api";
import { useRevealFocusedInput } from "../lib/keyboard-safe-area";
import { operationFor, type PendingOperation } from "../lib/operation";
import { rememberReportedMessage } from "../lib/reported-messages";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { ModalSheet } from "./ModalSheet";

export interface SafetyTarget {
  userId: string;
  name: string;
  messageId?: string;
}
type SheetView = "menu" | "report" | "block";

// 一覧の再読み込みは成功の後始末なので、待たず、失敗も表に出さない。
function notifyChanged(onChanged: () => void) {
  try {
    const result: unknown = onChanged();
    if (result instanceof Promise) result.catch(() => undefined);
  } catch {
    // The report or block already succeeded; the next sync catches up.
  }
}

// 通報とブロックを、画面に 1 つだけ置く下からのシートにまとめる。
// 書きかけは、シートを閉じても残す（送れたら消える）。
export function SafetySheet({
  snapshot,
  target,
  visible,
  disabled,
  onClose,
  onDone,
  onChanged,
}: {
  snapshot: Snapshot;
  target: SafetyTarget;
  visible: boolean;
  disabled: boolean;
  onClose: () => void;
  // 成功の文。呼び出し側の画面に出す。
  onDone: (text: string) => void;
  // 成功のあと、呼び出し側が再読み込みする。投げない・待たない。
  onChanged: () => void;
}) {
  const { styles } = useThemedStyles(createStyles);
  const userId = snapshot.user.id;
  const { userId: targetUserId, name, messageId } = target;
  const blocked = !!snapshot.blockedUserIds?.includes(targetUserId);
  const [view, setView] = useState<SheetView>("menu");
  const [shown, setShown] = useState(visible);
  const [reason, setReason] = useState<ReportReason | "">("");
  const [note, setNote] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const pending = useRef<PendingOperation | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const sendButton = useRef<ViewInstance>(null);
  // 詳しい内容の欄と送信ボタンを、キーボードの上に出す。
  const scrollContent = useRevealFocusedInput(scroll, sendButton);
  const sendBlock = !blocked && alsoBlock;
  // 開き直したら最初のメニューに戻す。書きかけは残す。
  if (shown !== visible) {
    setShown(visible);
    if (visible) {
      setView("menu");
      setError(null);
    }
  }
  function show(next: SheetView) {
    setError(null);
    setView(next);
  }
  const close = () => {
    if (!busy) onClose();
  };
  async function run(send: () => Promise<string>) {
    if (disabled || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    let text: string | null = null;
    try {
      text = await send();
      pending.current = null;
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
    if (text === null) return;
    onDone(text);
    // iOS の VoiceOver は live region を読まないので、結果を声で知らせる。
    // Android は呼び出し側の画面の live region が読む。
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
    onClose();
    notifyChanged(onChanged);
  }
  function sendReport() {
    if (!reason) return;
    const fields = {
      targetUserId,
      messageId,
      reason,
      note,
      block: sendBlock,
    };
    void run(async () => {
      pending.current = operationFor(
        pending.current,
        { report: targetUserId, ...fields },
        Crypto.randomUUID,
      );
      await api.reports.create({
        operationId: pending.current.id,
        ...fields,
      });
      if (messageId) rememberReportedMessage(userId, messageId);
      setReason("");
      setNote("");
      setAlsoBlock(true);
      return "通報を受け付けました。できるだけ早く確認します。";
    });
  }
  function blockPerson() {
    void run(async () => {
      pending.current = operationFor(
        pending.current,
        { block: targetUserId },
        Crypto.randomUUID,
      );
      await api.blocks.add({
        operationId: pending.current.id,
        userId: targetUserId,
      });
      return "ブロックしました";
    });
  }
  const errorText = error && (
    <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text>
  );
  const title =
    view === "menu"
      ? `${name}について`
      : view === "report"
        ? "通報する"
        : `${name}をブロックしますか？`;
  const cancel = (
    <Pressable
      accessibilityRole="button"
      disabled={busy}
      style={[styles.button, styles.outline, styles.action]}
      onPress={close}
    >
      <Text style={styles.link}>キャンセル</Text>
    </Pressable>
  );
  return (
    <ModalSheet title={title} visible={visible} onClose={close}>
      <ScrollView
        ref={scroll}
        innerViewRef={scrollContent}
        style={styles.scroll}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        {view === "menu" && (
          <>
            <Pressable
              accessibilityRole="button"
              style={[styles.button, styles.outline]}
              onPress={() => show("report")}
            >
              <Text style={styles.link}>通報する</Text>
            </Pressable>
            {!blocked && (
              <Pressable
                accessibilityRole="button"
                style={[styles.button, styles.outline]}
                onPress={() => show("block")}
              >
                <Text style={styles.destructiveText}>ブロックする</Text>
              </Pressable>
            )}
          </>
        )}
        {view === "report" && (
          <>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={styles.back}
              onPress={() => show("menu")}
            >
              <Text style={styles.link}>戻る</Text>
            </Pressable>
            <Text style={styles.hint}>
              {messageId
                ? `${name}さんのこの投稿を、運営に通報します。この端末では、通報した投稿を畳んで表示します。`
                : `${name}さんを運営に通報します。`}
            </Text>
            <Text style={styles.label}>通報の理由</Text>
            <View style={styles.group}>
              {REPORT_REASONS.map((value) => {
                const checked = reason === value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked }}
                    disabled={busy}
                    style={[styles.option, checked && styles.selected]}
                    onPress={() => setReason(value)}
                  >
                    <View style={[styles.mark, styles.radio]}>
                      {checked && <View style={[styles.dot, styles.radio]} />}
                    </View>
                    <Text style={styles.optionText}>
                      {REPORT_REASON_LABELS[value]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.label}>詳しい内容（任意）</Text>
            <TextInput
              accessibilityLabel="詳しい内容（任意）"
              style={styles.input}
              multiline
              maxLength={1000}
              editable={!busy}
              value={note}
              onChangeText={setNote}
            />
            {!blocked && (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: alsoBlock }}
                disabled={busy}
                style={[styles.option, alsoBlock && styles.selected]}
                onPress={() => setAlsoBlock(!alsoBlock)}
              >
                <View style={styles.mark}>
                  {alsoBlock && <View style={styles.dot} />}
                </View>
                <Text style={styles.optionText}>この人もブロックする</Text>
              </Pressable>
            )}
            {disabled && (
              <Text style={styles.hint}>
                送信するにはオンラインでログインしてください。
              </Text>
            )}
            {errorText}
            <View style={styles.actions}>
              {cancel}
              <Pressable
                ref={sendButton}
                accessibilityRole="button"
                disabled={busy || disabled || !reason}
                style={[
                  styles.button,
                  styles.primary,
                  styles.action,
                  (busy || disabled || !reason) && styles.dimmed,
                ]}
                onPress={sendReport}
              >
                <Text style={styles.primaryText}>
                  {busy ? "送信中…" : "通報を送信"}
                </Text>
              </Pressable>
            </View>
          </>
        )}
        {view === "block" && (
          <>
            <Text style={styles.hint}>
              相手の投稿は畳んで表示され、相手からの通知と招待が届かなくなります。タスクやプロジェクトの共有はそのままです。相手には知らされません。解除は「設定」→「ブロック中のユーザー」からできます。
            </Text>
            {disabled && (
              <Text style={styles.hint}>
                送信するにはオンラインでログインしてください。
              </Text>
            )}
            {errorText}
            <View style={styles.actions}>
              {cancel}
              <Pressable
                accessibilityRole="button"
                disabled={busy || disabled}
                style={[
                  styles.button,
                  styles.destructive,
                  styles.action,
                  (busy || disabled) && styles.dimmed,
                ]}
                onPress={blockPerson}
              >
                <Text style={styles.destructiveButtonText}>
                  {busy ? "処理中…" : "ブロックする"}
                </Text>
              </Pressable>
            </View>
          </>
        )}
      </ScrollView>
    </ModalSheet>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    scroll: { flexShrink: 1 },
    body: { padding: 20, gap: 14 },
    button: {
      minHeight: 44,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    outline: { borderWidth: 1, borderColor: colors.border },
    primary: { backgroundColor: colors.primary },
    destructive: { backgroundColor: colors.destructive },
    action: { flex: 1 },
    actions: { flexDirection: "row", gap: 10 },
    back: {
      minHeight: 44,
      alignSelf: "flex-start",
      justifyContent: "center",
    },
    link: { color: colors.primary, fontSize: 15, fontWeight: "700" },
    primaryText: {
      color: colors.primaryForeground,
      fontSize: 15,
      fontWeight: "700",
    },
    destructiveText: {
      color: colors.destructive,
      fontSize: 15,
      fontWeight: "700",
    },
    destructiveButtonText: {
      color: colors.primaryForeground,
      fontSize: 15,
      fontWeight: "700",
    },
    hint: { color: colors.mutedForeground, fontSize: 13, lineHeight: 22 },
    label: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    group: { gap: 8 },
    option: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    selected: { borderColor: colors.primary, backgroundColor: colors.accent },
    optionText: { flexShrink: 1, color: colors.foreground, fontSize: 15 },
    mark: {
      width: 22,
      height: 22,
      borderRadius: 6,
      borderWidth: 2,
      borderColor: colors.primary,
      alignItems: "center",
      justifyContent: "center",
    },
    radio: { borderRadius: 11 },
    dot: {
      width: 10,
      height: 10,
      borderRadius: 3,
      backgroundColor: colors.primary,
    },
    input: {
      minHeight: 96,
      borderWidth: 1,
      borderColor: colors.input,
      backgroundColor: colors.card,
      color: colors.foreground,
      borderRadius: 12,
      padding: 14,
      fontSize: 16,
      textAlignVertical: "top",
    },
    error: { color: colors.destructive, lineHeight: 21 },
    dimmed: { opacity: 0.5 },
  });
