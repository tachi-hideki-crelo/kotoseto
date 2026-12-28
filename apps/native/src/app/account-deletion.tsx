import { ORPCError } from "@orpc/client";
import {
  ACCOUNT_DELETION_BACKUP_NOTE,
  ACCOUNT_DELETION_CONFLICT,
  ACCOUNT_DELETION_ERASED,
  ACCOUNT_DELETION_GOOGLE_NOTE,
  ACCOUNT_DELETION_KEPT,
  ACCOUNT_DELETION_NETWORK_ERROR,
  ACCOUNT_DELETION_OWNER_BLOCKED,
  ACCOUNT_DELETION_SIGNED_OUT,
  type AccountDeletionChoices,
  type AccountDeletionPlan,
  accountDeletionBillingNote,
  canContinue,
  confirmationMatches,
  decisionsFrom,
  deletionOutcomeUnknown,
  deletionSignedOut,
} from "@taskroom/shared";
import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsHeader } from "../components/SettingsMenu";
import {
  deletedButLocalDataKept,
  loggedOutButLocalDataKept,
} from "../lib/account-deletion";
import { api, errorMessage } from "../lib/api";
import { ipadContentWidth } from "../lib/ipad-layout";
import { operationFor, type PendingOperation } from "../lib/operation";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";

type Step = 1 | 2 | 3;

export default function AccountDeletionRoute() {
  const { userId } = useWorkspace();
  return <AccountDeletion key={userId ?? "signed-out"} />;
}

function AccountDeletion() {
  const workspace = useWorkspace();
  const { colors, styles } = useThemedStyles(createStyles);
  const [plan, setPlan] = useState<AccountDeletionPlan | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [choices, setChoices] = useState<AccountDeletionChoices>({});
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingOperation | null>(null);
  const lock = useRef(false);
  const mounted = useRef(true);
  const disabled = !workspace.editable;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await api.account.prepareDeletion();
      if (!mounted.current) return false;
      setPlan(next);
      return true;
    } catch (cause) {
      if (mounted.current) setLoadError(errorMessage(cause));
      return false;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function submit() {
    if (!plan || disabled || lock.current || !confirmationMatches(text)) return;
    if (!canContinue(plan, choices)) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const decisions = decisionsFrom(plan, choices);
      const confirmation = text.trim();
      pending.current = operationFor(
        pending.current,
        { decisions, confirmation },
        Crypto.randomUUID,
      );
      await api.account.delete({
        decisions,
        confirmation,
        operationId: pending.current.id,
      });
      // The server has removed every session. Forget the account on this
      // device and go back to the login screen.
      const cleaned = await workspace.forgetAccount().catch(() => false);
      router.replace("/");
      if (!cleaned) Alert.alert("端末内のデータ", deletedButLocalDataKept);
    } catch (cause) {
      if (!mounted.current) return;
      if (deletionSignedOut(cause)) {
        const cleaned = await workspace.forgetAccount().catch(() => false);
        router.replace("/");
        Alert.alert(
          "ログイン",
          cleaned
            ? ACCOUNT_DELETION_SIGNED_OUT
            : `${ACCOUNT_DELETION_SIGNED_OUT}\n${loggedOutButLocalDataKept}`,
        );
      } else if (cause instanceof ORPCError && cause.code === "CONFLICT") {
        // Membership changed after the plan was prepared: nothing was deleted.
        pending.current = null;
        setChoices({});
        setText("");
        setStep(1);
        setPlan(null);
        const reloaded = await load();
        if (mounted.current && reloaded) setError(ACCOUNT_DELETION_CONFLICT);
      } else
        setError(
          deletionOutcomeUnknown(cause)
            ? ACCOUNT_DELETION_NETWORK_ERROR
            : errorMessage(cause),
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const memberName = (projectId: string, userId: string) =>
    plan?.shared
      .find((p) => p.projectId === projectId)
      ?.members.find((m) => m.id === userId)?.name;
  const choose = (projectId: string, value: AccountDeletionChoices[string]) => {
    setError(null);
    setChoices((current) => ({ ...current, [projectId]: value }));
  };
  const close = () => {
    if (busy) return;
    if (router.canGoBack()) router.back();
    else router.replace("/settings");
  };
  const errorText = error && (
    <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text>
  );
  return (
    <SafeAreaView style={styles.page}>
      <SettingsHeader title="退会" fallback="/settings" onBack={close} />
      <ScrollView
        contentContainerStyle={[styles.content, ipadContentWidth(720)]}
        keyboardShouldPersistTaps="handled"
      >
        {!plan ? (
          loadError ? (
            <>
              <Text accessibilityRole="alert" style={styles.error}>
                {loadError}
              </Text>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={close}
                  style={[styles.outlineButton, styles.action]}
                >
                  <Text style={styles.link}>閉じる</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void load()}
                  style={[styles.primaryButton, styles.action]}
                >
                  <Text style={styles.primaryText}>再試行</Text>
                </Pressable>
              </View>
            </>
          ) : (
            <View style={styles.loading}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.hint}>読み込んでいます…</Text>
              {errorText}
            </View>
          )
        ) : plan.blocked ? (
          <>
            <Text style={styles.text}>{ACCOUNT_DELETION_OWNER_BLOCKED}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={close}
              style={styles.outlineButton}
            >
              <Text style={styles.link}>閉じる</Text>
            </Pressable>
          </>
        ) : (
          <>
            {step === 1 && (
              <>
                <Text accessibilityRole="header" style={styles.heading}>
                  ホストのプロジェクト
                </Text>
                {plan.shared.length > 0 && (
                  <Text style={styles.hint}>
                    ほかのメンバーもいるプロジェクトは、ホストを譲るか、削除するかを選んでください。すべて選ぶと次へ進めます。
                  </Text>
                )}
                {plan.shared.map((project) => {
                  const choice = choices[project.projectId];
                  return (
                    <View key={project.projectId} style={styles.group}>
                      <Text style={styles.label}>{project.name}の扱い</Text>
                      {project.members.map((m) => {
                        const selected =
                          choice?.action === "transfer" &&
                          choice.userId === m.id;
                        return (
                          <Pressable
                            key={m.id}
                            accessibilityRole="radio"
                            accessibilityLabel={`${project.name}のホストを${m.name}に譲る`}
                            accessibilityState={{ selected, disabled: busy }}
                            disabled={busy}
                            onPress={() =>
                              choose(project.projectId, {
                                action: "transfer",
                                userId: m.id,
                              })
                            }
                            style={[styles.option, selected && styles.selected]}
                          >
                            <Text style={styles.text}>{m.name}に譲る</Text>
                          </Pressable>
                        );
                      })}
                      <Pressable
                        accessibilityRole="radio"
                        accessibilityLabel={`${project.name}を削除する`}
                        accessibilityState={{
                          selected: choice?.action === "delete",
                          disabled: busy,
                        }}
                        disabled={busy}
                        onPress={() =>
                          choose(project.projectId, { action: "delete" })
                        }
                        style={[
                          styles.option,
                          choice?.action === "delete" && styles.selected,
                        ]}
                      >
                        <Text style={styles.text}>削除する</Text>
                      </Pressable>
                    </View>
                  );
                })}
                {plan.solo.length > 0 && (
                  <View style={styles.group}>
                    <Text style={styles.hint}>
                      ほかのメンバーがいないプロジェクトは、退会と同時に削除されます。
                    </Text>
                    {plan.solo.map((project) => (
                      <Text key={project.projectId} style={styles.text}>
                        ・{project.name}（削除されます）
                      </Text>
                    ))}
                  </View>
                )}
                {plan.shared.length === 0 && plan.solo.length === 0 && (
                  <Text style={styles.hint}>
                    ホストを務めているプロジェクトはありません。
                  </Text>
                )}
                {errorText}
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={close}
                    style={[styles.outlineButton, styles.action]}
                  >
                    <Text style={styles.link}>キャンセル</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: disabled || !canContinue(plan, choices),
                    }}
                    disabled={disabled || !canContinue(plan, choices)}
                    onPress={() => {
                      setError(null);
                      setStep(2);
                    }}
                    style={[
                      styles.primaryButton,
                      styles.action,
                      (disabled || !canContinue(plan, choices)) &&
                        styles.dimmed,
                    ]}
                  >
                    <Text style={styles.primaryText}>次へ</Text>
                  </Pressable>
                </View>
              </>
            )}
            {step === 2 && (
              <>
                <Text accessibilityRole="header" style={styles.heading}>
                  確認
                </Text>
                <View style={styles.group}>
                  <Text style={styles.label}>消えるもの</Text>
                  {ACCOUNT_DELETION_ERASED.map((item) => (
                    <Text key={item} style={styles.text}>
                      ・{item}
                    </Text>
                  ))}
                </View>
                <View style={styles.group}>
                  <Text style={styles.label}>残るもの</Text>
                  <Text style={styles.text}>{ACCOUNT_DELETION_KEPT}</Text>
                </View>
                {(plan.shared.length > 0 || plan.solo.length > 0) && (
                  <View style={styles.group}>
                    <Text style={styles.label}>プロジェクトの扱い</Text>
                    {plan.solo.map((project) => (
                      <Text key={project.projectId} style={styles.text}>
                        ・{project.name}：削除されます
                      </Text>
                    ))}
                    {plan.shared.map((project) => {
                      const choice = choices[project.projectId];
                      return (
                        <Text key={project.projectId} style={styles.text}>
                          ・{project.name}：
                          {choice?.action === "transfer"
                            ? `${memberName(project.projectId, choice.userId)}に譲る`
                            : "削除する"}
                        </Text>
                      );
                    })}
                  </View>
                )}
                {plan.billing && (
                  <View style={styles.group}>
                    <Text style={styles.label}>プラスの契約</Text>
                    <Text style={styles.text}>
                      {accountDeletionBillingNote(plan.billing)}
                    </Text>
                  </View>
                )}
                <View style={styles.group}>
                  <Text style={styles.label}>Google カレンダー</Text>
                  <Text style={styles.text}>
                    {ACCOUNT_DELETION_GOOGLE_NOTE}
                  </Text>
                </View>
                <View style={styles.group}>
                  <Text style={styles.label}>バックアップ</Text>
                  <Text style={styles.text}>
                    {ACCOUNT_DELETION_BACKUP_NOTE}
                  </Text>
                </View>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setStep(1)}
                    style={[styles.outlineButton, styles.action]}
                  >
                    <Text style={styles.link}>戻る</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    onPress={() => setStep(3)}
                    style={[
                      styles.primaryButton,
                      styles.action,
                      disabled && styles.dimmed,
                    ]}
                  >
                    <Text style={styles.primaryText}>次へ</Text>
                  </Pressable>
                </View>
              </>
            )}
            {step === 3 && (
              <>
                <Text accessibilityRole="header" style={styles.heading}>
                  退会の確定
                </Text>
                <Text style={styles.hint}>
                  この操作は取り消せません。確定するには、下の欄に「退会する」と入力してください。
                </Text>
                <Text style={styles.label}>
                  確認のため「退会する」と入力してください
                </Text>
                <TextInput
                  accessibilityLabel="確認のため「退会する」と入力してください"
                  value={text}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect={false}
                  editable={!busy}
                  onChangeText={(value) => {
                    setText(value);
                    setError(null);
                  }}
                  style={styles.input}
                />
                {errorText}
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => {
                      setError(null);
                      setStep(2);
                    }}
                    style={[styles.outlineButton, styles.action]}
                  >
                    <Text style={styles.link}>戻る</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: disabled || busy || !confirmationMatches(text),
                      busy,
                    }}
                    disabled={disabled || busy || !confirmationMatches(text)}
                    onPress={() => void submit()}
                    style={[
                      styles.destructiveButton,
                      styles.action,
                      (disabled || busy || !confirmationMatches(text)) &&
                        styles.dimmed,
                    ]}
                  >
                    {busy ? (
                      <ActivityIndicator color={colors.primaryForeground} />
                    ) : (
                      <Text style={styles.primaryText}>退会する</Text>
                    )}
                  </Pressable>
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: colors.background },
    content: { paddingHorizontal: 20, paddingBottom: 30, gap: 14 },
    heading: { color: colors.foreground, fontSize: 18, fontWeight: "700" },
    label: { color: colors.foreground, fontSize: 14, fontWeight: "600" },
    text: { color: colors.foreground, fontSize: 15, lineHeight: 22 },
    hint: { color: colors.mutedForeground, fontSize: 13, lineHeight: 22 },
    error: { color: colors.destructive, lineHeight: 21 },
    link: { color: colors.primary, fontSize: 15 },
    loading: { alignItems: "center", gap: 10, paddingVertical: 20 },
    group: { gap: 8 },
    option: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 14,
    },
    selected: { borderColor: colors.primary, backgroundColor: colors.accent },
    input: {
      borderWidth: 1,
      borderColor: colors.input,
      backgroundColor: colors.card,
      color: colors.foreground,
      borderRadius: 12,
      padding: 14,
      fontSize: 16,
    },
    actions: { flexDirection: "row", gap: 10 },
    action: { flex: 1 },
    outlineButton: {
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      alignItems: "center",
    },
    primaryButton: {
      backgroundColor: colors.primary,
      padding: 14,
      borderRadius: 12,
      alignItems: "center",
    },
    destructiveButton: {
      backgroundColor: colors.destructive,
      padding: 14,
      borderRadius: 12,
      alignItems: "center",
    },
    primaryText: {
      color: colors.primaryForeground,
      fontWeight: "700",
      fontSize: 15,
    },
    dimmed: { opacity: 0.5 },
  });
