import { AuthFlow, AuthRequestError } from "@taskroom/shared";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  googleCallbackURL,
  oauthLoginError,
  withoutOAuthError,
} from "../lib/auth-callback";
import { clearCache } from "../lib/cache";
import { webContactUrl } from "../lib/contact";
import { Button } from "./common";
import { Turnstile } from "./Turnstile";

async function request(
  path: string,
  body?: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  const response = await fetch(`/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers: body
      ? { "Content-Type": "application/json", ...headers }
      : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const value: unknown = await response.json();
  if (!response.ok)
    throw new AuthRequestError(
      response.status,
      value &&
        typeof value === "object" &&
        "message" in value &&
        typeof value.message === "string"
        ? value.message
        : "",
    );
  return value;
}
// Starts a provider's OAuth redirect and only follows an https URL on its host.
async function oauthRedirect(provider: "google" | "apple", host: string) {
  const value = await request("/sign-in/social", {
    provider,
    callbackURL: googleCallbackURL(location.origin, location.search),
    // A refused sign-in (a suspended account) returns here with ?error=.
    errorCallbackURL: `${location.origin}/`,
  });
  const target =
    value &&
    typeof value === "object" &&
    "url" in value &&
    typeof value.url === "string"
      ? new URL(value.url)
      : null;
  if (target?.protocol !== "https:" || target.hostname !== host)
    throw new Error("認証先を確認できませんでした。");
  location.assign(target.href);
  await new Promise<void>(() => {});
}
export function AuthPanel({
  googleReady,
  appleReady = false,
  emailReady,
  turnstileSiteKey,
  refresh,
  resetToken,
}: {
  googleReady: boolean;
  appleReady?: boolean;
  emailReady: boolean;
  turnstileSiteKey?: string | null;
  refresh: () => Promise<unknown>;
  resetToken?: string | null;
}) {
  const callback = useRef(refresh);
  callback.current = refresh;
  const [token] = useState(resetToken ?? null);
  const [flow] = useState(
    () =>
      new AuthFlow(
        {
          request,
          begin: () => clearCache(),
          google: () => oauthRedirect("google", "accounts.google.com"),
          apple: () => oauthRedirect("apple", "appleid.apple.com"),
          authenticated: async () => {
            if (location.pathname === "/reset-password")
              history.replaceState(null, "", "/");
            await callback.current();
          },
          cancel: async () => {
            await request("/sign-out", {});
            await clearCache();
          },
          resetRedirect: `${location.origin}/reset-password`,
        },
        token,
      ),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.snapshot);
  // Set when Google sent the visitor back with an error; shown until they act.
  const [oauthError, setOauthError] = useState(() =>
    oauthLoginError(location.search),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileRound, setTurnstileRound] = useState(0);
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  const needsTurnstile = state.mode === "register" && !!turnstileSiteKey;
  useEffect(() => {
    if (token) history.replaceState(null, "", "/reset-password");
    void flow.load();
  }, [flow, token]);
  useEffect(() => {
    if (oauthError)
      history.replaceState(null, "", withoutOAuthError(location.href));
  }, [oauthError]);
  useEffect(() => {
    if (state.mode === "confirm" || state.notice) setPassword("");
  }, [state.mode, state.notice]);
  useEffect(() => {
    const deadline = Date.now() + (state.confirmation?.retryAfter ?? 0) * 1000;
    const tick = () =>
      setWait(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [state.confirmation]);
  const confirming = state.mode === "confirm";
  return (
    <div className="auth-panel">
      {confirming ? (
        <>
          <h2>メールを確認してください</h2>
          <p>
            {state.confirmation?.email}{" "}
            に届いた6桁のコードを入力してください。有効期限は5分です。
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void flow.verify(code);
            }}
          >
            <label htmlFor="auth-code">確認コード</label>
            <input
              id="auth-code"
              className="auth-code"
              value={code}
              onChange={(e) =>
                setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
              }
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              disabled={state.busy}
            />
            <Button
              type="submit"
              className="primary-button"
              disabled={state.busy || code.length !== 6}
            >
              確認してログイン
            </Button>
          </form>
          <Button
            variant="outline"
            disabled={state.busy || wait > 0}
            onClick={() => {
              setCode("");
              void flow.resend();
            }}
          >
            {wait ? `${wait}秒後に再送できます` : "確認メールを再送"}
          </Button>
          <button
            type="button"
            className="auth-link"
            disabled={state.busy}
            onClick={() => void flow.cancel()}
          >
            ログインをやり直す
          </button>
        </>
      ) : (
        <>
          {state.mode === "login" || state.mode === "register" ? (
            <>
              {appleReady && (
                <Button
                  className="apple-button"
                  aria-label="Appleでサインイン"
                  disabled={state.busy}
                  onClick={() => {
                    setOauthError(null);
                    void flow.apple();
                  }}
                >
                  <svg
                    className="apple-logo"
                    viewBox="0 0 814 1000"
                    width="18"
                    height="22"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path
                      fill="currentColor"
                      d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z"
                    />
                  </svg>
                  Appleでサインイン
                </Button>
              )}
              {
                <Button
                  className="google-button"
                  disabled={state.busy || !googleReady}
                  onClick={() => {
                    setOauthError(null);
                    void flow.google();
                  }}
                >
                  <span className="google-g">G</span>Googleでログイン
                </Button>
              }
              {appleReady && (
                <small className="apple-note">
                  {
                    "Apple でメールアドレスを非公開にすると、ほかの方法で登録したアカウントとは別のアカウントになります。"
                  }
                </small>
              )}
              {emailReady && (
                <div className="auth-mode">
                  <button
                    type="button"
                    disabled={state.busy}
                    aria-pressed={state.mode === "login"}
                    onClick={() => {
                      setOauthError(null);
                      flow.mode("login");
                    }}
                  >
                    ログイン
                  </button>
                  <button
                    type="button"
                    disabled={state.busy}
                    aria-pressed={state.mode === "register"}
                    onClick={() => {
                      setOauthError(null);
                      flow.mode("register");
                    }}
                  >
                    新規登録
                  </button>
                </div>
              )}
            </>
          ) : (
            <h2>
              {state.mode === "reset"
                ? "パスワードを再設定"
                : "新しいパスワード"}
            </h2>
          )}
          {emailReady && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setOauthError(null);
                if (state.mode === "reset") void flow.reset(email);
                else if (state.mode === "newPassword" && token)
                  void flow.newPassword(token, password);
                else
                  void flow
                    .credentials(email, password, name, turnstileToken)
                    .then((sent) => {
                      if (!sent || !needsTurnstile) return;
                      // The token was spent; wait for the new widget's one.
                      setTurnstileToken(null);
                      setTurnstileFailed(false);
                      setTurnstileRound((n) => n + 1);
                    });
              }}
            >
              {state.mode === "register" && (
                <>
                  <label htmlFor="auth-name">名前</label>
                  <input
                    id="auth-name"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                    required
                    disabled={state.busy}
                  />
                </>
              )}
              {state.mode !== "newPassword" && (
                <>
                  <label htmlFor="auth-email">メールアドレス</label>
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    maxLength={254}
                    required
                    disabled={state.busy}
                  />
                </>
              )}
              {state.mode !== "reset" && (
                <>
                  <label htmlFor="auth-password">
                    パスワード
                    {state.mode === "register" || state.mode === "newPassword"
                      ? "（10文字以上）"
                      : ""}
                  </label>
                  <div className="password-field">
                    <input
                      id="auth-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={
                        state.mode === "login"
                          ? "current-password"
                          : "new-password"
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={state.mode === "login" ? undefined : 10}
                      maxLength={128}
                      required
                      disabled={state.busy}
                    />
                    <button
                      type="button"
                      className="password-toggle"
                      aria-label="パスワードを表示"
                      title={
                        showPassword ? "パスワードを隠す" : "パスワードを表示"
                      }
                      aria-pressed={showPassword}
                      aria-controls="auth-password"
                      onClick={() => setShowPassword((value) => !value)}
                    >
                      {showPassword ? (
                        <EyeOff size={18} aria-hidden />
                      ) : (
                        <Eye size={18} aria-hidden />
                      )}
                    </button>
                  </div>
                </>
              )}
              {needsTurnstile && turnstileSiteKey && (
                <>
                  <Turnstile
                    key={turnstileRound}
                    siteKey={turnstileSiteKey}
                    onToken={(token) => {
                      setTurnstileToken(token);
                      if (token) setTurnstileFailed(false);
                    }}
                    onError={() => setTurnstileFailed(true)}
                  />
                  {!turnstileToken && (
                    <small role={turnstileFailed ? "alert" : undefined}>
                      {turnstileFailed
                        ? "ロボットではないことの確認を読み込めませんでした。ページを読み込み直してください。"
                        : "ロボットではないことの確認が済むと登録できます。"}
                    </small>
                  )}
                </>
              )}
              <Button
                type="submit"
                className="primary-button"
                disabled={state.busy || (needsTurnstile && !turnstileToken)}
              >
                {state.busy
                  ? "確認中…"
                  : state.mode === "register"
                    ? "登録して確認メールを送信"
                    : state.mode === "reset"
                      ? "再設定メールを送信"
                      : state.mode === "newPassword"
                        ? "パスワードを変更"
                        : "メールアドレスでログイン"}
              </Button>
            </form>
          )}
          {emailReady && (
            <button
              type="button"
              className="auth-link"
              disabled={state.busy}
              onClick={() => {
                setOauthError(null);
                flow.mode(state.mode === "login" ? "reset" : "login");
              }}
            >
              {state.mode === "login"
                ? "パスワードを忘れた方"
                : "ログインに戻る"}
            </button>
          )}
        </>
      )}
      {state.notice && (
        <p className="auth-notice" role="status">
          {state.notice}
        </p>
      )}
      {(state.error ?? oauthError) && (
        <p className="auth-error" role="alert">
          {state.error ?? oauthError}
        </p>
      )}
      {!confirming &&
        emailReady &&
        (state.mode === "login" || state.mode === "register") && (
          <small>はじめての方は「新規登録」から登録できます。</small>
        )}
      <small className="legal-consent">
        登録すると、
        <a href="/terms" target="_blank" rel="noreferrer">
          利用規約
        </a>
        と
        <a href="/privacy" target="_blank" rel="noreferrer">
          プライバシーポリシー
        </a>
        に同意したことになります。
      </small>
      <small className="legal-consent">
        お困りのときは
        <a href={webContactUrl()} target="_blank" rel="noreferrer">
          お問い合わせ
        </a>
        からご連絡ください。
      </small>
      <small className="legal-consent">
        <a href="/legal/commerce" target="_blank" rel="noreferrer">
          特定商取引法に基づく表記
        </a>
      </small>
    </div>
  );
}
