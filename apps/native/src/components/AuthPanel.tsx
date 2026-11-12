import { AuthFlow, AuthRequestError, authConfigSchema } from "@taskroom/shared";
import { fetch } from "expo/fetch";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { API_ORIGIN, authClient } from "../lib/auth";
import { ipadContentWidth } from "../lib/ipad-layout";
import {
  useKeyboardSafeEdges,
  useRevealFocusedInput,
} from "../lib/keyboard-safe-area";
import { type AppColors, useThemedStyles } from "../lib/theme";
import { useWorkspace } from "../lib/workspace";
import { TurnstileField } from "./TurnstileField";

async function request(
  path: string,
  body?: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  const result = await authClient.$fetch<unknown>(path, {
    method: body ? "POST" : "GET",
    body,
    headers,
  });
  if (result.error)
    throw new AuthRequestError(result.error.status, result.error.message ?? "");
  return result.data;
}
// A failed open leaves the screen as it is; the sentence stays readable.
function openLegal(path: "/terms" | "/privacy") {
  void Linking.openURL(`${API_ORIGIN}${path}`).catch(() => {});
}
export function AuthPanel() {
  const { styles } = useThemedStyles(createStyles);
  const workspace = useWorkspace();
  const current = useRef(workspace);
  current.current = workspace;
  const [config, setConfig] = useState<ReturnType<
    typeof authConfigSchema.parse
  > | null>(null);
  const [flow] = useState(
    () =>
      new AuthFlow({
        request,
        google: async () => {
          const result = await authClient.signIn.social({
            provider: "google",
            callbackURL: "/",
            // The library drops the result URL of the login browser, so the app
            // cannot read an error from a deep link. Send refusals to the web
            // login screen instead, which explains them inside that browser.
            errorCallbackURL: `${API_ORIGIN}/`,
          });
          if (result.error)
            throw new AuthRequestError(
              result.error.status,
              result.error.message ?? "",
            );
        },
        authenticated: async () => {
          await current.current.confirmSession();
        },
        cancel: async () => {
          await current.current.logout();
        },
        resetRedirect: `${API_ORIGIN}/reset-password`,
      }),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.snapshot);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileRound, setTurnstileRound] = useState(0);
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  // A new challenge starts whenever the sign-up form opens again.
  useEffect(() => {
    if (state.mode === "register") setTurnstileFailed(false);
  }, [state.mode]);
  const scroll = useRef<ScrollView>(null);
  const submitButton = useRef<View>(null);
  const safeEdges = useKeyboardSafeEdges();
  // Bring the login button up with the field so the form can be sent at once.
  const scrollContent = useRevealFocusedInput(scroll, submitButton);
  useEffect(() => {
    let active = true;
    void fetch(`${API_ORIGIN}/api/config`)
      .then((response) => response.json())
      .then((value) => {
        if (active) setConfig(authConfigSchema.parse(value));
      })
      .catch(() => {
        if (active) setConfig(null);
      });
    void flow.load();
    return () => {
      active = false;
    };
  }, [flow]);
  useEffect(() => {
    if (state.mode === "confirm" || state.notice) setPassword("");
  }, [state.mode, state.notice]);
  useEffect(() => {
    const deadline = Date.now() + (state.confirmation?.retryAfter ?? 0) * 1000;
    const tick = () =>
      setWait(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [state.confirmation]);
  const confirming = state.mode === "confirm";
  const disabled = state.busy || !workspace.online;
  const needsTurnstile =
    state.mode === "register" && !!config?.turnstileSiteKey;
  const waitingTurnstile = needsTurnstile && !turnstileToken;
  function submit() {
    if (confirming) void flow.verify(code);
    else if (state.mode === "reset") void flow.reset(email);
    else
      void flow
        .credentials(email, password, name, turnstileToken)
        .then((sent) => {
          if (sent && needsTurnstile) {
            // The token was spent; wait for the new widget's one.
            setTurnstileToken(null);
            setTurnstileFailed(false);
            setTurnstileRound((n) => n + 1);
          }
        });
  }
  return (
    <SafeAreaView style={styles.page} edges={safeEdges}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          ref={scroll}
          innerViewRef={scrollContent}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
        >
          <View style={[styles.card, ipadContentWidth(480)]}>
            <Image
              source={require("../../assets/icon.png")}
              style={styles.icon}
              accessibilityLabel="コトセト"
            />
            <Text style={styles.brand}>コトセト</Text>
            <Text style={styles.heading}>
              {confirming
                ? "メールを確認してください"
                : state.mode === "reset"
                  ? "パスワードを再設定"
                  : "チームの仕事を、ひとつの場所に。"}
            </Text>
            {confirming ? (
              <>
                <Text style={styles.note}>
                  {state.confirmation?.email}{" "}
                  に届いた6桁のコードを入力してください。有効期限は5分です。
                </Text>
                <Text style={styles.label}>確認コード</Text>
                <TextInput
                  accessibilityLabel="確認コード"
                  style={[styles.input, styles.code]}
                  value={code}
                  onChangeText={(value) =>
                    setCode(value.replace(/\D/g, "").slice(0, 6))
                  }
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="sms-otp"
                  maxLength={6}
                  editable={!disabled}
                />
              </>
            ) : (
              <>
                {(state.mode === "login" || state.mode === "register") && (
                  <>
                    {config?.googleReady && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={disabled}
                        onPress={() => void flow.google()}
                        style={[styles.google, disabled && styles.disabled]}
                      >
                        <Text style={styles.text}>G　Googleでログイン</Text>
                      </Pressable>
                    )}
                    {config?.emailReady && (
                      <View style={styles.modes}>
                        {(["login", "register"] as const).map((mode) => (
                          <Pressable
                            key={mode}
                            accessibilityRole="button"
                            accessibilityState={{
                              selected: state.mode === mode,
                            }}
                            disabled={disabled}
                            onPress={() => flow.mode(mode)}
                            style={[
                              styles.mode,
                              state.mode === mode && styles.selected,
                            ]}
                          >
                            <Text style={styles.text}>
                              {mode === "login" ? "ログイン" : "新規登録"}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    )}
                  </>
                )}
                {config?.emailReady && (
                  <>
                    {state.mode === "register" && (
                      <>
                        <Text style={styles.label}>名前</Text>
                        <TextInput
                          accessibilityLabel="名前"
                          style={styles.input}
                          value={name}
                          onChangeText={setName}
                          maxLength={120}
                          autoComplete="name"
                          editable={!disabled}
                        />
                      </>
                    )}
                    <Text style={styles.label}>メールアドレス</Text>
                    <TextInput
                      accessibilityLabel="メールアドレス"
                      style={styles.input}
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="email"
                      maxLength={254}
                      editable={!disabled}
                    />
                    {state.mode !== "reset" && (
                      <>
                        <Text style={styles.label}>
                          パスワード
                          {state.mode === "register" ? "（10文字以上）" : ""}
                        </Text>
                        <View style={styles.passwordField}>
                          <TextInput
                            accessibilityLabel="パスワード"
                            style={[styles.input, styles.passwordInput]}
                            value={password}
                            onChangeText={setPassword}
                            secureTextEntry={!showPassword}
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoComplete={
                              state.mode === "register"
                                ? "new-password"
                                : "current-password"
                            }
                            maxLength={128}
                            editable={!disabled}
                          />
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="パスワードを表示"
                            accessibilityState={{ selected: showPassword }}
                            hitSlop={4}
                            style={styles.passwordToggle}
                            onPress={() => setShowPassword((value) => !value)}
                          >
                            <Text style={styles.linkText}>
                              {showPassword ? "隠す" : "表示"}
                            </Text>
                          </Pressable>
                        </View>
                      </>
                    )}
                    {needsTurnstile && (
                      <>
                        <TurnstileField
                          key={turnstileRound}
                          onToken={(token) => {
                            setTurnstileToken(token);
                            if (token) setTurnstileFailed(false);
                          }}
                          onError={() => setTurnstileFailed(true)}
                        />
                        {waitingTurnstile && (
                          <Text style={styles.note}>
                            {turnstileFailed
                              ? "ロボットではないことの確認を読み込めませんでした。新規登録を開き直してください。"
                              : "ロボットではないことの確認が済むと登録できます。"}
                          </Text>
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}
            {(confirming || config?.emailReady) && (
              <Pressable
                ref={submitButton}
                accessibilityRole="button"
                disabled={
                  disabled ||
                  (confirming && code.length !== 6) ||
                  (!confirming && waitingTurnstile)
                }
                onPress={submit}
                style={[
                  styles.primary,
                  (disabled ||
                    (confirming && code.length !== 6) ||
                    (!confirming && waitingTurnstile)) &&
                    styles.disabled,
                ]}
              >
                <Text style={styles.primaryText}>
                  {state.busy
                    ? "確認中…"
                    : confirming
                      ? "確認してログイン"
                      : state.mode === "register"
                        ? "登録して確認メールを送信"
                        : state.mode === "reset"
                          ? "再設定メールを送信"
                          : "メールアドレスでログイン"}
                </Text>
              </Pressable>
            )}
            {confirming && (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={disabled || wait > 0}
                  onPress={() => {
                    setCode("");
                    void flow.resend();
                  }}
                  style={styles.link}
                >
                  <Text
                    style={[
                      styles.linkText,
                      (disabled || wait > 0) && styles.disabled,
                    ]}
                  >
                    {wait ? `${wait}秒後に再送できます` : "確認メールを再送"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={disabled}
                  onPress={() => void flow.cancel()}
                  style={styles.link}
                >
                  <Text style={styles.linkText}>ログインをやり直す</Text>
                </Pressable>
              </>
            )}
            {!confirming && config?.emailReady && (
              <Pressable
                accessibilityRole="button"
                disabled={disabled}
                onPress={() =>
                  flow.mode(state.mode === "login" ? "reset" : "login")
                }
                style={styles.link}
              >
                <Text style={styles.linkText}>
                  {state.mode === "login"
                    ? "パスワードを忘れた方"
                    : "ログインに戻る"}
                </Text>
              </Pressable>
            )}
            {state.notice && (
              <Text accessibilityRole="text" style={styles.note}>
                {state.notice}
              </Text>
            )}
            {state.error && (
              <Text accessibilityRole="alert" style={styles.error}>
                {state.error}
              </Text>
            )}
            {!workspace.online && (
              <Text style={styles.error}>
                インターネットに接続してください。
              </Text>
            )}
            {!config && workspace.online && (
              <Text style={styles.note}>
                接続設定を読み込めませんでした。画面を開き直してください。
              </Text>
            )}
            {!confirming &&
              config?.emailReady &&
              (state.mode === "login" || state.mode === "register") && (
                <Text style={styles.note}>
                  はじめての方は「新規登録」から登録できます。
                </Text>
              )}
            {!confirming && (
              <Text style={styles.note}>
                登録すると、
                <Text
                  accessibilityRole="link"
                  style={styles.linkText}
                  onPress={() => openLegal("/terms")}
                >
                  利用規約
                </Text>
                と
                <Text
                  accessibilityRole="link"
                  style={styles.linkText}
                  onPress={() => openLegal("/privacy")}
                >
                  プライバシーポリシー
                </Text>
                に同意したことになります。
              </Text>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    flex: { flex: 1 },
    page: { flex: 1, backgroundColor: colors.background },
    content: { flexGrow: 1, justifyContent: "center", padding: 24 },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 24,
      padding: 24,
      gap: 16,
    },
    icon: { width: 48, height: 48, borderRadius: 12 },
    brand: { color: colors.foreground, fontSize: 26, fontWeight: "800" },
    heading: {
      color: colors.foreground,
      fontSize: 22,
      fontWeight: "700",
      lineHeight: 34,
    },
    note: { color: colors.mutedForeground, fontSize: 13, lineHeight: 22 },
    label: { color: colors.foreground, fontWeight: "600", fontSize: 13 },
    input: {
      borderColor: colors.input,
      borderWidth: 1,
      backgroundColor: colors.background,
      color: colors.foreground,
      borderRadius: 12,
      padding: 13,
      fontSize: 16,
      minHeight: 48,
    },
    code: { letterSpacing: 8, fontSize: 22 },
    passwordField: { justifyContent: "center" },
    passwordInput: { paddingRight: 64 },
    passwordToggle: {
      position: "absolute",
      right: 4,
      minWidth: 52,
      minHeight: 40,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
    },
    google: {
      borderColor: colors.input,
      borderWidth: 1,
      padding: 15,
      borderRadius: 12,
      alignItems: "center",
    },
    text: { color: colors.foreground, fontWeight: "600" },
    modes: { flexDirection: "row", gap: 8 },
    mode: {
      flex: 1,
      padding: 12,
      borderRadius: 12,
      alignItems: "center",
      backgroundColor: colors.muted,
    },
    selected: { backgroundColor: colors.accent },
    primary: {
      padding: 15,
      minHeight: 48,
      borderRadius: 12,
      alignItems: "center",
      backgroundColor: colors.primary,
    },
    primaryText: { color: colors.primaryForeground, fontWeight: "700" },
    link: { paddingVertical: 8, minHeight: 40, alignItems: "center" },
    linkText: { color: colors.primary, fontSize: 13 },
    error: { color: colors.destructive, fontSize: 13, lineHeight: 22 },
    disabled: { opacity: 0.5 },
  });
