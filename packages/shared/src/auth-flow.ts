import { z } from "zod";

// Header carrying the sign-up Turnstile token (read by @taskroom/auth).
export const TURNSTILE_HEADER = "x-turnstile-token";
// Cloudflare's documented maximum token length.
export const TURNSTILE_TOKEN_MAX_LENGTH = 2048;

export const authConfigSchema = z.object({
  local: z.boolean(),
  googleReady: z.boolean(),
  // Older servers omit it; treat as false.
  appleReady: z.boolean().optional(),
  emailReady: z.boolean(),
  // Older servers omit it; null means sign-ups need no Turnstile token.
  turnstileSiteKey: z.string().nullish(),
});
export const confirmationSchema = z.object({
  required: z.boolean(),
  email: z.string(),
  delivered: z.boolean(),
  retryAfter: z.number().int().min(0).max(60),
  // Only the send endpoint reports it: false means the server skipped the send
  // (cooldown) and no new mail went out. Older servers omit it.
  sent: z.boolean().optional(),
});
export type AuthMode =
  | "login"
  | "register"
  | "confirm"
  | "reset"
  | "newPassword";
export type Confirmation = z.infer<typeof confirmationSchema>;
export class AuthRequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
// authErrorMessage shows only messages that start with Japanese text.
const PASSWORD_LENGTH_MESSAGE = "パスワードは10〜128文字で入力してください。";
export function authErrorMessage(cause: unknown) {
  const message = cause instanceof Error ? cause.message : "";
  // Never render arbitrary provider errors, tokens, or SQL details.
  if (
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(message) &&
    message.length <= 180
  )
    return message;
  if (cause instanceof AuthRequestError) {
    if (cause.status === 429)
      return "試行回数が上限に達しました。時間をおいて再試行してください。";
    if (cause.status === 401)
      return "メールアドレス・パスワードを確認し、ログインをやり直してください。";
    if (cause.status === 403)
      return "このアカウントではログインできません。別の方法でお試しください。";
    if (cause.status === 400 || cause.status === 422)
      return "入力内容を確認してください。登録済みの場合はログインしてください。";
  }
  return "接続できませんでした。時間をおいて再試行してください。";
}
export interface AuthState {
  mode: AuthMode;
  busy: boolean;
  error: string | null;
  notice: string | null;
  confirmation: Confirmation | null;
}
export interface AuthTransport {
  begin?: () => Promise<void>;
  request(
    path: string,
    body?: Record<string, unknown>,
    headers?: Record<string, string>,
  ): Promise<unknown>;
  google(): Promise<void>;
  // Optional: only transports that offer Sign in with Apple implement it.
  apple?: () => Promise<void>;
  authenticated(): Promise<void>;
  cancel(): Promise<void>;
  resetRedirect: string;
}
// One shared flow for Web and native. A synchronous lock prevents repeated
// submits from producing multiple sessions, emails, or screen transitions.
export class AuthFlow {
  state: AuthState;
  private listeners = new Set<() => void>();
  private locked = false;
  constructor(
    private transport: AuthTransport,
    resetToken?: string | null,
  ) {
    this.state = {
      mode: resetToken ? "newPassword" : "login",
      busy: false,
      error: null,
      notice: null,
      confirmation: null,
    };
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.state;
  private change(value: Partial<AuthState>) {
    this.state = { ...this.state, ...value };
    for (const listener of this.listeners) listener();
  }
  mode(mode: "login" | "register" | "reset") {
    if (!this.locked && this.state.mode !== "confirm")
      this.change({ mode, error: null, notice: null });
  }
  private async run(action: () => Promise<void>) {
    if (this.locked) return;
    this.locked = true;
    this.change({ busy: true, error: null, notice: null });
    try {
      await action();
    } catch (cause) {
      this.change({ error: authErrorMessage(cause) });
    } finally {
      this.locked = false;
      this.change({ busy: false });
    }
  }
  private async check(send = true) {
    const status = confirmationSchema.parse(
      await this.transport.request("/confirmation/status"),
    );
    if (!status.required) {
      await this.transport.authenticated();
      return;
    }
    this.change({ mode: "confirm", confirmation: status });
    if (send && !status.delivered && !status.retryAfter) await this.sendCode();
  }
  load = () =>
    this.run(async () => {
      if (this.state.mode === "newPassword") return;
      try {
        await this.check();
      } catch (cause) {
        if (!(cause instanceof AuthRequestError && cause.status === 401))
          throw cause;
      }
    });
  // turnstileToken is single use. Resolves to whether the credentials were
  // sent, so the screen renews its Turnstile widget only when a token was spent.
  async credentials(
    email: string,
    password: string,
    name: string,
    turnstileToken?: string | null,
  ) {
    let sent = false;
    await this.run(async () => {
      const registering = this.state.mode === "register";
      if (!z.email().safeParse(email.trim()).success)
        throw new Error("メールアドレスを確認してください。");
      if (registering && !name.trim())
        throw new Error("名前を入力してください。");
      if (registering && name.trim().length > 120)
        throw new Error("名前は120文字以内で入力してください。");
      if (registering && (password.length < 10 || password.length > 128))
        throw new Error(PASSWORD_LENGTH_MESSAGE);
      await this.transport.begin?.();
      sent = true;
      await this.transport.request(
        registering ? "/sign-up/email" : "/sign-in/email",
        {
          email: email.trim(),
          password,
          ...(registering ? { name: name.trim() } : {}),
        },
        registering && turnstileToken
          ? { [TURNSTILE_HEADER]: turnstileToken }
          : undefined,
      );
      await this.check();
    });
    return sent;
  }
  google = () =>
    this.run(async () => {
      await this.transport.begin?.();
      await this.transport.google();
      await this.check();
    });
  apple = () =>
    this.run(async () => {
      if (!this.transport.apple) return;
      await this.transport.begin?.();
      await this.transport.apple();
      await this.check();
    });
  private async sendCode() {
    let status: Confirmation;
    try {
      status = confirmationSchema.parse(
        await this.transport.request("/confirmation/send", {}),
      );
    } catch (cause) {
      const [result] = await Promise.allSettled([
        this.transport.request("/confirmation/status"),
      ]);
      if (result.status === "fulfilled") {
        const parsed = confirmationSchema.safeParse(result.value);
        if (parsed.success) this.change({ confirmation: parsed.data });
      }
      throw cause;
    }
    this.change({
      confirmation: status,
      notice:
        status.delivered && status.sent !== false
          ? "確認メールを送信しました。"
          : null,
    });
    if (!status.required) await this.transport.authenticated();
  }
  // A pending login only lives for a limited time. When the server no longer
  // knows it, leave the confirmation screen instead of retrying a dead session.
  private async whileConfirming(action: () => Promise<void>) {
    try {
      await action();
    } catch (cause) {
      if (
        this.state.mode === "confirm" &&
        cause instanceof AuthRequestError &&
        cause.status === 401
      ) {
        this.change({ mode: "login", confirmation: null });
        throw new Error(
          "ログインの有効期限が切れました。もう一度ログインしてください。",
        );
      }
      throw cause;
    }
  }
  resend = () => this.run(() => this.whileConfirming(() => this.sendCode()));
  verify(code: string) {
    return this.run(() =>
      this.whileConfirming(async () => {
        if (!/^\d{6}$/.test(code))
          throw new Error("6桁の確認コードを入力してください。");
        z.object({ confirmed: z.literal(true) }).parse(
          await this.transport.request("/confirmation/verify", { code }),
        );
        await this.transport.authenticated();
      }),
    );
  }
  cancel = () =>
    this.run(async () => {
      await this.transport.cancel();
      this.change({ mode: "login", confirmation: null });
    });
  reset(email: string) {
    return this.run(async () => {
      if (!z.email().safeParse(email.trim()).success)
        throw new Error("メールアドレスを確認してください。");
      await this.transport.request("/request-password-reset", {
        email: email.trim(),
        redirectTo: this.transport.resetRedirect,
      });
      this.change({
        notice:
          "登録済みの場合、パスワード再設定メールを送信しました。メールのリンクを開いてください。",
      });
    });
  }
  newPassword(token: string, password: string) {
    return this.run(async () => {
      if (password.length < 10 || password.length > 128)
        throw new Error(PASSWORD_LENGTH_MESSAGE);
      await this.transport.request("/reset-password", {
        token,
        newPassword: password,
      });
      this.change({
        mode: "login",
        notice: "パスワードを変更しました。ログインしてください。",
      });
    });
  }
}
