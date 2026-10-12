import { ORPCError } from "@orpc/server";
import type { Context, Env } from "@taskroom/api/context";
import {
  profilePersonColumns,
  profilePersonJoins,
} from "@taskroom/api/profile";
import { createAuth } from "@taskroom/auth";
import { createDb } from "@taskroom/db";
import type { Person } from "@taskroom/shared";

export function isLocal(request: Request, env: Env) {
  return (
    env.APP_ENV === "development" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname)
  );
}
export async function getIdentity(
  request: Request,
  env: Env,
): Promise<{ user: Person; sessionId: string } | null> {
  if (isLocal(request, env)) {
    const requested =
      request.headers
        .get("cookie")
        ?.match(/(?:^|;\s*)taskroom_dev=([^;]+)/)?.[1] ?? "demo-owner";
    if (!["demo-owner", "demo-member", "demo-outsider"].includes(requested))
      return null;
    const user = await env.DB.prepare(
      `SELECT ${profilePersonColumns} FROM user u ${profilePersonJoins} WHERE u.id=?`,
    )
      .bind(requested)
      .first<Person>();
    return user ? { user, sessionId: "local" } : null;
  }
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32)
    return null;
  const session = await createAuth(env, createDb(env)).api.getSession({
    headers: request.headers,
  });
  if (!session?.user.emailVerified) return null;
  const confirmed = await env.DB.prepare(
    "SELECT 1 FROM session WHERE id=? AND user_id=? AND email_confirmed=1 AND expires_at>?",
  )
    .bind(session.session.id, session.user.id, Date.now())
    .first();
  if (!confirmed) return null;
  const person = await env.DB.prepare(
    `SELECT ${profilePersonColumns} FROM user u ${profilePersonJoins} WHERE u.id=?`,
  )
    .bind(session.user.id)
    .first<Person>();
  if (!person) return null;
  return {
    user: person,
    sessionId: session.session.id,
  };
}
export async function contextFor(
  request: Request,
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Context & { sessionId: string }> {
  const identity = await getIdentity(request, env);
  if (!identity)
    throw new ORPCError("UNAUTHORIZED", { message: "ログインしてください" });
  return {
    env,
    request,
    db: createDb(env),
    user: identity.user,
    sessionId: identity.sessionId,
    local: isLocal(request, env),
    waitUntil,
  };
}
export function validOrigin(request: Request, env: Env) {
  const origin = request.headers.get("Origin");
  if (!origin) return request.headers.get("Sec-Fetch-Site") !== "cross-site";
  if (origin === env.APP_ORIGIN) return true;
  return (
    isLocal(request, env) &&
    [
      "http://127.0.0.1:5173",
      "http://localhost:5173",
      "http://127.0.0.1:8787",
      "http://localhost:8787",
    ].includes(origin)
  );
}
export async function rateLimit(request: Request, env: Env) {
  const now = Date.now(),
    window = Math.floor(now / 60000);
  const key = `${request.headers.get("CF-Connecting-IP") ?? "local"}:${window}`;
  const row = await env.DB.prepare(
    "INSERT INTO request_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count",
  )
    .bind(key, now + 120000)
    .first<{ count: number }>();
  if (row && row.count > (isLocal(request, env) ? 3000 : 240))
    throw new ORPCError("TOO_MANY_REQUESTS", {
      message: "アクセスが集中しています。少し待って再試行してください。",
    });
}
