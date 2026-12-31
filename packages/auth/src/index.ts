import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { expo } from "@better-auth/expo";
import type { Database } from "@taskroom/db";
import * as schema from "@taskroom/db/schema/auth";
import {
  ACCOUNT_SUSPENDED_CODE,
  SUSPENDED_MESSAGE,
  TURNSTILE_HEADER,
} from "@taskroom/shared";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import type { OAuth2Tokens } from "better-auth/oauth2";
import { z } from "zod";
import { APPLE_BUNDLE_ID, type AppleConfig, appleReady } from "./apple";
import {
  codeDigest,
  confirmationEnabled,
  emailReady,
  sendAuthEmail,
} from "./email";
import { rotatedSecrets, signingSecret } from "./secrets";
import { turnstileEnabled, verifyTurnstile } from "./turnstile";

export * from "./apple";
export * from "./secrets";
export { SUSPENDED_MESSAGE };

const DAILY_SIGNUP_CAP = 50;
const signupDayKey = (now: number) =>
  `signup:service:day:${Math.floor(now / 86_400_000)}`;

export interface AuthConfig extends AppleConfig {
  DB: D1Database;
  APP_ORIGIN: string;
  APP_ENV: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_SECRETS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  OWNER_EMAIL?: string;
  RESEND_API_KEY?: string;
  AUTH_MAIL_FROM?: string;
  AUTH_EMAIL_ENABLED?: string;
  REVIEW_ACCOUNT_EMAIL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}
export function createAuth(
  env: AuthConfig,
  database: Database,
  options: {
    googleRefreshAccessToken?: (refreshToken: string) => Promise<OAuth2Tokens>;
    appleClientSecret?: string;
  } = {},
) {
  const ready = emailReady(env);
  return betterAuth({
    database: drizzleAdapter(database, { provider: "sqlite", schema }),
    baseURL: env.APP_ORIGIN,
    basePath: "/api/auth",
    // With BETTER_AUTH_SECRETS set, Better Auth signs with its first entry and
    // keeps this one only to decrypt tokens stored before the rotation.
    secret: env.BETTER_AUTH_SECRET,
    secrets: rotatedSecrets(env),
    logger: {
      level: "warn",
      log: (level, message, ...args) => {
        const error = args.find((value: unknown) => value instanceof Error);
        const types = [
          "Error",
          "TypeError",
          "APIError",
          "SyntaxError",
          "DrizzleQueryError",
        ];
        const entry = JSON.stringify({
          event: "auth_library_event",
          level,
          operation: /session/i.test(message)
            ? "session"
            : /password/i.test(message)
              ? "password"
              : /user/i.test(message)
                ? "user"
                : "authentication",
          type:
            error && types.includes(error.name) ? error.name : "UnknownError",
        });
        if (level === "error") console.error(entry);
        else console.warn(entry);
      },
    },
    // Apple posts the web sign-in result back with form_post from its origin.
    trustedOrigins: [
      env.APP_ORIGIN,
      "kotoseto://",
      ...(appleReady(env) ? ["https://appleid.apple.com"] : []),
    ],
    plugins: [expo()],
    emailAndPassword: {
      enabled: ready,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      // The session confirmation gate verifies both registration and each
      // login, including Google. Unconfirmed sessions cannot access app data.
      requireEmailVerification: false,
      autoSignIn: true,
      resetPasswordTokenExpiresIn: 15 * 60,
      revokeSessionsOnPasswordReset: true,
      // Also the widget keys whose login had already expired: no session is
      // left to end them with.
      onPasswordReset: async ({ user }) => {
        await env.DB.prepare("DELETE FROM widget_keys WHERE user_id=?")
          .bind(user.id)
          .run();
      },
      sendResetPassword: async ({ user, url, token }) => {
        if (new URL(url).origin !== env.APP_ORIGIN)
          throw new APIError("BAD_REQUEST", {
            message: "再設定先を確認できませんでした。",
          });
        const link = new URL("/reset-password", env.APP_ORIGIN);
        link.hash = new URLSearchParams({ token }).toString();
        await sendAuthEmail(env, {
          email: user.email,
          purpose: "reset",
          url: link.href,
          id: crypto.randomUUID(),
        });
      },
    },
    socialProviders: {
      ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
              scope: ["openid", "email", "profile"],
              prompt: "select_account",
              ...(options.googleRefreshAccessToken
                ? { refreshAccessToken: options.googleRefreshAccessToken }
                : {}),
            },
          }
        : {}),
      ...(appleReady(env)
        ? {
            apple: {
              clientId: env.APPLE_SERVICE_ID,
              clientSecret: options.appleClientSecret ?? "",
              appBundleIdentifier: APPLE_BUNDLE_ID,
            },
          }
        : {}),
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
      additionalFields: {
        emailConfirmed: {
          type: "boolean",
          defaultValue: true,
          input: false,
          returned: true,
        },
      },
    },
    // No trustedProviders: an OAuth sign-in joins an existing user only when the
    // provider verified the email and the local user's email is verified too.
    account: { encryptOAuthTokens: true, accountLinking: { enabled: true } },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-up/email": { window: 600, max: 5 },
        "/sign-in/email": { window: 600, max: 20 },
        "/sign-in/social": { window: 600, max: 20 },
      },
    },
    advanced: {
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: env.APP_ENV === "production",
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: env.APP_ENV === "production",
      },
    },
    disabledPaths: ["/send-verification-email", "/verify-email"],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (
          (ctx.path === "/sign-up/email" || ctx.path === "/update-user") &&
          ctx.body?.image !== undefined &&
          ctx.body.image !== null
        ) {
          const image = z
            .url()
            .max(2048)
            .refine((value) => {
              const url = new URL(value);
              return (
                url.protocol === "https:" && !url.username && !url.password
              );
            })
            .safeParse(ctx.body.image);
          if (!image.success)
            throw new APIError("BAD_REQUEST", {
              message: "アイコンのURLを確認してください。",
            });
        }
        if (ctx.path.startsWith("/reset-password/"))
          throw new APIError("NOT_FOUND", {
            message: "ページが見つかりません。",
          });
        if (ctx.path === "/sign-up/email") {
          const body = z
            .object({
              name: z.string().trim().min(1).max(120),
              email: z.email().max(254),
            })
            .safeParse(ctx.body);
          if (!body.success)
            throw new APIError("BAD_REQUEST", {
              message: "名前とメールアドレスを確認してください。",
            });
          ctx.body.name = body.data.name;
          // After the per-IP rate limit and input checks, so rejected requests
          // never reach siteverify.
          if (turnstileEnabled(env))
            await verifyTurnstile(
              env,
              ctx.headers?.get(TURNSTILE_HEADER),
              ctx.headers?.get("cf-connecting-ip"),
            );
        }
        const publicPaths = [
          "/get-session",
          "/sign-out",
          "/sign-in/social",
          "/sign-in/email",
          "/sign-up/email",
          "/request-password-reset",
          "/reset-password",
        ];
        if (publicPaths.includes(ctx.path) || ctx.path.startsWith("/callback/"))
          return;
        const current = await getSessionFromCtx(ctx);
        if (!current) return;
        const confirmed = await env.DB.prepare(
          "SELECT 1 FROM session s JOIN user u ON u.id=s.user_id WHERE s.id=? AND s.user_id=? AND s.email_confirmed=1 AND s.expires_at>? AND u.deleted_at IS NULL AND u.suspended_at IS NULL",
        )
          .bind(current.session.id, current.user.id, Date.now())
          .first();
        if (!confirmed)
          throw new APIError("FORBIDDEN", {
            message: "確認コードを入力してログインしてください。",
          });
      }),
      // Changing the password ends the widget keys as resetting it does, also
      // those whose login had already expired.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/change-password") return;
        const changed = z
          .object({ user: z.object({ id: z.string() }) })
          .safeParse(ctx.context.returned);
        if (!changed.success) return;
        await env.DB.prepare("DELETE FROM widget_keys WHERE user_id=?")
          .bind(changed.data.user.id)
          .run();
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // One shared daily cap on email sign-ups so many IPs together
          // cannot use up the sign-up mail pool or grow never-confirmed rows.
          // It runs only for requests that passed validation and the
          // already-registered check. A new address reserves itself and takes
          // a slot in one D1 batch (one transaction): the reservation is only
          // inserted while the day is below the cap, and the shared count
          // rises only when that insert happened (changes()=1). So a
          // reservation always means a counted slot, nothing is left half
          // done if D1 fails, and concurrent sign-ups cannot pass the cap. An
          // address that already holds a reservation (a concurrent duplicate,
          // or a retry after the account insert failed) goes through without
          // being counted again. OAuth creation is not capped.
          before: async (user, context) => {
            // Apple sends a name only on the first authorization, and not at
            // all when the person hides it.
            const named = user.name?.trim()
              ? undefined
              : { data: { ...user, name: "ユーザー" } };
            if (context?.path !== "/sign-up/email") return named;
            const now = Date.now(),
              expires = now + 2 * 86_400_000,
              day = signupDayKey(now);
            const address = `signup:address:${Math.floor(now / 86_400_000)}:${await codeDigest(signingSecret(env), user.email.trim().toLowerCase())}`;
            const [, , reserved] = await env.DB.batch([
              env.DB.prepare(
                "INSERT INTO request_limits(key,count,expires_at) SELECT ?,1,? WHERE COALESCE((SELECT count FROM request_limits WHERE key=?),0)<? ON CONFLICT(key) DO NOTHING",
              ).bind(address, expires, day, DAILY_SIGNUP_CAP),
              env.DB.prepare(
                "INSERT INTO request_limits(key,count,expires_at) SELECT ?,1,? WHERE changes()=1 ON CONFLICT(key) DO UPDATE SET count=count+1",
              ).bind(day, expires),
              env.DB.prepare(
                "SELECT 1 AS reserved FROM request_limits WHERE key=?",
              ).bind(address),
            ]);
            if (!reserved?.results.length)
              throw new APIError("TOO_MANY_REQUESTS", {
                message:
                  "本日の新規登録の受付が上限に達しました。日本時間の午前9時以降にもう一度お試しください。",
              });
            return named;
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            // A suspended account never gets a session, whatever the sign-in
            // method, so a sign-in is refused before any code is sent.
            const suspended = await env.DB.prepare(
              "SELECT suspended_at FROM user WHERE id=?",
            )
              .bind(session.userId)
              .first<{ suspended_at: number | null }>();
            if (suspended?.suspended_at != null)
              throw new APIError("FORBIDDEN", {
                code: ACCOUNT_SUSPENDED_CODE,
                message: SUSPENDED_MESSAGE,
              });
            if (!confirmationEnabled(env))
              return { data: { ...session, emailConfirmed: true } };
            // Store reviewers cannot receive the code: exactly one configured,
            // already verified address skips it, only for the password sign-in
            // endpoint, and never when it is the owner's address.
            const reviewEmail = env.REVIEW_ACCOUNT_EMAIL?.trim().toLowerCase();
            const ownerEmail = env.OWNER_EMAIL?.trim().toLowerCase();
            if (
              reviewEmail &&
              reviewEmail !== ownerEmail &&
              context?.path === "/sign-in/email"
            ) {
              const row = await env.DB.prepare(
                "SELECT email FROM user WHERE id=? AND email_verified=1 AND login_confirmed_at IS NOT NULL",
              )
                .bind(session.userId)
                .first<{ email: string }>();
              if (row?.email.trim().toLowerCase() === reviewEmail) {
                console.warn(JSON.stringify({ event: "review_account_login" }));
                return { data: { ...session, emailConfirmed: true } };
              }
            }
            return { data: { ...session, emailConfirmed: false } };
          },
        },
        delete: {
          // Runs once the session is gone, so no key can be issued for it any
          // more. A login that merely expired keeps its widget keys.
          after: async (session) => {
            if (new Date(session.expiresAt).getTime() <= Date.now()) return;
            await env.DB.prepare("DELETE FROM widget_keys WHERE session_id=?")
              .bind(session.id)
              .run();
          },
        },
      },
    },
  });
}
