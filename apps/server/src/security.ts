import { ORPCError } from "@orpc/server";
import type { Context, Env } from "@taskroom/api/context";
import {
  profilePersonColumns,
  profilePersonJoins,
} from "@taskroom/api/profile";
import { type FoundWidgetKey, findWidgetKey } from "@taskroom/api/widget-key";
import { authSecretReady, createAuth } from "@taskroom/auth";
import { createDb } from "@taskroom/db";
import type { Person } from "@taskroom/shared";

export interface SyncConnection {
  userId: string;
  sessionId: string;
  projectId: string | null;
}

export async function authorizedSyncConnections(
  env: Env,
  connections: readonly SyncConnection[],
) {
  const authorized = new Set<number>();
  // One JSON parameter avoids D1's 100-parameter limit. At the platform's
  // 32,768 hibernated sockets this takes 33 queries, below the Free limit of 50.
  const batchSize = 1000;
  for (let offset = 0; offset < connections.length; offset += batchSize) {
    const batch = connections.slice(offset, offset + batchSize);
    const result = await env.DB.prepare(
      "SELECT CAST(c.key AS INTEGER) AS connectionIndex FROM json_each(?) c WHERE ((?=1 AND json_extract(c.value,'$.sessionId')='local' AND EXISTS(SELECT 1 FROM user lu WHERE lu.id=json_extract(c.value,'$.userId') AND lu.deleted_at IS NULL AND lu.suspended_at IS NULL)) OR EXISTS(SELECT 1 FROM session s JOIN user u ON u.id=s.user_id AND u.email_verified=1 AND u.deleted_at IS NULL AND u.suspended_at IS NULL WHERE s.id=json_extract(c.value,'$.sessionId') AND s.user_id=json_extract(c.value,'$.userId') AND s.expires_at>? AND s.email_confirmed=1)) AND (json_extract(c.value,'$.projectId') IS NULL OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=json_extract(c.value,'$.projectId') AND m.user_id=json_extract(c.value,'$.userId')))",
    )
      .bind(
        JSON.stringify(batch),
        env.APP_ENV === "development" ? 1 : 0,
        Date.now(),
      )
      .all<{ connectionIndex: number }>();
    for (const row of result.results)
      authorized.add(offset + row.connectionIndex);
  }
  return authorized;
}

// Seeded local accounts the development session switcher may sign in as.
export const DEV_USER_IDS = [
  "demo-owner",
  "demo-member",
  "demo-outsider",
  "demo-newcomer",
  "demo-leaver",
  "demo-first",
  "demo-invitee",
];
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
    if (!DEV_USER_IDS.includes(requested)) return null;
    const user = await env.DB.prepare(
      `SELECT ${profilePersonColumns} FROM user u ${profilePersonJoins} WHERE u.id=? AND u.deleted_at IS NULL AND u.suspended_at IS NULL`,
    )
      .bind(requested)
      .first<Person>();
    return user ? { user, sessionId: "local" } : null;
  }
  if (!authSecretReady(env)) return null;
  const session = await createAuth(env, createDb(env)).api.getSession({
    headers: request.headers,
  });
  if (!session?.user.emailVerified) return null;
  const confirmed = await env.DB.prepare(
    "SELECT 1 FROM session s JOIN user u ON u.id=s.user_id WHERE s.id=? AND s.user_id=? AND s.email_confirmed=1 AND s.expires_at>? AND u.deleted_at IS NULL AND u.suspended_at IS NULL",
  )
    .bind(session.session.id, session.user.id, Date.now())
    .first();
  if (!confirmed) return null;
  const person = await env.DB.prepare(
    `SELECT ${profilePersonColumns} FROM user u ${profilePersonJoins} WHERE u.id=? AND u.deleted_at IS NULL AND u.suspended_at IS NULL`,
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
// For /api/native/widget/* only. The key alone decides who is asking; a cookie
// sent along is ignored.
export async function widgetContextFor(
  request: Request,
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<{ context: Context; key: FoundWidgetKey }> {
  const found = await findWidgetKey(env, request.headers.get("Authorization"));
  if (!found) {
    // Anything but a GET was already counted by address on its way in.
    if (request.method === "GET") await rateLimit(request, env);
    throw new ORPCError("UNAUTHORIZED", { message: "ログインしてください" });
  }
  // By person, not by key: new keys must not add to what one person can read.
  // Giving a key up is never held back by what was read with it.
  if (request.method !== "DELETE")
    await rateLimit(request, env, found.user.id, "widget-user");
  return {
    key: found,
    context: {
      env,
      request,
      db: createDb(env),
      user: found.user,
      sessionId: `widget:${found.keyId}`,
      local: isLocal(request, env),
      waitUntil,
    },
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
export async function rateLimit(
  request: Request,
  env: Env,
  subject = request.headers.get("CF-Connecting-IP") ?? "local",
  bucket: "requests" | "sync-ip" | "sync-user" | "widget-user" = "requests",
) {
  const now = Date.now(),
    window = Math.floor(now / 60000);
  // Each tab subscribes once per project and once for the account. Keep
  // fan-out off the mutation budget, and limit each authorized user/scope
  // independently so additional projects do not consume each other's quota.
  const limit =
    bucket === "sync-ip"
      ? 3000
      : bucket === "sync-user" || bucket === "widget-user"
        ? 60
        : isLocal(request, env)
          ? 3000
          : 240;
  const key = `${bucket === "requests" ? "" : `${bucket}:`}${subject}:${window}`;
  const row = await env.DB.prepare(
    "INSERT INTO request_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count",
  )
    .bind(key, now + 120000)
    .first<{ count: number }>();
  if (row && row.count > limit)
    throw new ORPCError("TOO_MANY_REQUESTS", {
      message: "アクセスが集中しています。少し待って再試行してください。",
    });
}
