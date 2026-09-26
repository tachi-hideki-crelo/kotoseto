import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { expo } from "@better-auth/expo";
import type { Database } from "@taskroom/db";
import * as schema from "@taskroom/db/schema/auth";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";

export interface AuthConfig {
  DB: D1Database;
  APP_ORIGIN: string;
  APP_ENV: string;
  BETTER_AUTH_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  OWNER_EMAIL?: string;
}
export function createAuth(env: AuthConfig, database: Database) {
  return betterAuth({
    database: drizzleAdapter(database, { provider: "sqlite", schema }),
    baseURL: env.APP_ORIGIN,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.APP_ORIGIN, "kotoseto://"],
    plugins: [expo()],
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
              scope: ["openid", "email", "profile"],
              prompt: "select_account",
            },
          }
        : {},
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
    },
    account: { encryptOAuthTokens: true },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
    advanced: {
      disableOriginCheck: false,
      useSecureCookies: env.APP_ENV === "production",
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: env.APP_ENV === "production",
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (
              env.OWNER_EMAIL &&
              user.email.toLowerCase() === env.OWNER_EMAIL.toLowerCase()
            )
              return { data: user };
            const invite = await env.DB.prepare(
              "SELECT id FROM invitations WHERE lower(email)=? AND revoked=0 AND accepted_by IS NULL AND expires_at>? LIMIT 1",
            )
              .bind(user.email.toLowerCase(), new Date().toISOString())
              .first();
            if (!invite)
              throw new APIError("FORBIDDEN", {
                message: "招待されたGoogleアカウントでログインしてください",
              });
            return { data: user };
          },
        },
      },
    },
  });
}
