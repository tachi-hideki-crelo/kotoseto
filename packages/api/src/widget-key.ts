import { ORPCError } from "@orpc/server";
import { idSchema, type Person } from "@taskroom/shared";
import { z } from "zod";
import type { Context, Env } from "./context";
import { profilePersonColumns, profilePersonJoins } from "./profile";
import {
  atomic,
  digest,
  projectGuard,
  replayOperation,
  setTaskStatus,
  sql,
  taskForUser,
} from "./services";

// A widget key lets one installation's home screen widget read its own slots
// and complete tasks without the app's login. It is accepted only by
// /api/native/widget/*, and outlives the login's expiry on purpose: the widget
// keeps refreshing while the app is not opened. What ends a login early (sign
// out, password reset, suspension, account deletion) ends its keys too.
const KEY_LIFETIME = 90 * 86_400_000;
const KEYS_PER_USER = 10;
const keyPattern = /^Bearer (kwk_[A-Za-z0-9_-]{43})$/;

export const widgetKeyRequestSchema = z
  .object({
    // Random and known only to the installation. It has two and takes them in
    // turn, so that its key works until it has stored the next one.
    installationId: z.uuid(),
    platform: z.enum(["ios", "android"]),
  })
  .strict();

export async function issueWidgetKey(
  ctx: Context,
  input: z.infer<typeof widgetKeyRequestSchema>,
) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = `kwk_${btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")}`;
  const now = Date.now();
  const expiresAt = now + KEY_LIFETIME;
  // Conditional on the login in the same statement, so a key issued while the
  // login is being ended is not left behind.
  const guard = ctx.local
    ? { query: "1", values: [] }
    : {
        query:
          "EXISTS(SELECT 1 FROM session s JOIN user u ON u.id=s.user_id WHERE s.id=? AND s.user_id=? AND s.expires_at>? AND s.email_confirmed=1 AND u.deleted_at IS NULL AND u.suspended_at IS NULL)",
        values: [ctx.sessionId, ctx.user.id, now],
      };
  const [issued] = await ctx.env.DB.batch([
    sql(
      ctx,
      `INSERT INTO widget_keys(id,user_id,session_id,key_hash,platform,created_at,expires_at) SELECT ?,?,?,?,?,?,? WHERE ${guard.query} ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,session_id=excluded.session_id,key_hash=excluded.key_hash,platform=excluded.platform,created_at=excluded.created_at,expires_at=excluded.expires_at`,
      input.installationId,
      ctx.user.id,
      ctx.sessionId,
      await digest(key),
      input.platform,
      now,
      expiresAt,
      ...guard.values,
    ),
    // Reinstalling the app leaves unused keys behind; the oldest go first.
    sql(
      ctx,
      `DELETE FROM widget_keys WHERE user_id=? AND id NOT IN (SELECT id FROM widget_keys WHERE user_id=? ORDER BY id=? DESC,session_id=? DESC,created_at DESC,id LIMIT ${KEYS_PER_USER})`,
      ctx.user.id,
      ctx.user.id,
      // Never the one just issued, whatever the clock says, nor the one this
      // login's device uses until it has stored the new one.
      input.installationId,
      ctx.sessionId,
    ),
  ]);
  if (!issued.meta.changes)
    throw new ORPCError("UNAUTHORIZED", { message: "ログインしてください" });
  // Whose key it is, as the server sees it: the app may have changed users since it asked.
  return { key, expiresAt, userId: ctx.user.id };
}

export interface FoundWidgetKey {
  keyId: string;
  keyHash: string;
  user: Person;
}

// Every reason a key does not work gives the same null.
export async function findWidgetKey(
  env: Env,
  authorization: string | null,
): Promise<FoundWidgetKey | null> {
  const key = authorization?.match(keyPattern)?.[1];
  if (!key) return null;
  const keyHash = await digest(key);
  const row = await env.DB.prepare(
    `SELECT k.id AS keyId,${profilePersonColumns} FROM widget_keys k JOIN user u ON u.id=k.user_id ${profilePersonJoins} WHERE k.key_hash=? AND k.expires_at>? AND u.email_verified=1 AND u.deleted_at IS NULL AND u.suspended_at IS NULL`,
  )
    .bind(keyHash, Date.now())
    .first<Person & { keyId: string }>();
  if (!row) return null;
  const { keyId, ...user } = row;
  return { keyId, keyHash, user };
}

// Only this very key: the installation may have been given a new one meanwhile.
export async function revokeWidgetKey(
  env: Env,
  key: Pick<FoundWidgetKey, "keyId" | "keyHash">,
) {
  await env.DB.prepare("DELETE FROM widget_keys WHERE id=? AND key_hash=?")
    .bind(key.keyId, key.keyHash)
    .run();
}

// How long a widget waits between refreshes. Raising the setting lowers the
// load at once, without a new app version.
export function widgetRefreshMinutes(env: Env): number {
  const minutes = Number(env.WIDGET_REFRESH_MINUTES?.trim() || "60");
  return Number.isFinite(minutes)
    ? Math.min(1440, Math.max(30, Math.round(minutes)))
    : 60;
}

export const widgetSlotsInput = z
  .string()
  .regex(/^[1-4](,[1-4]){0,3}$/)
  .transform((value) => new Set(value.split(",").map(Number)));
export const widgetCompletionSchema = z
  .object({
    taskId: idSchema,
    operationId: z.uuid(),
  })
  .strict();

// The same change as the app's check: the status only, at the current version.
export async function completeWidgetTask(
  ctx: Context,
  input: z.infer<typeof widgetCompletionSchema>,
) {
  // A repeated request, its first response lost, succeeds without effect: the
  // task may have been reopened, deleted or closed to this person since. The
  // record has its own kind and no version, so nothing else passes for it.
  const kind = "widget.complete";
  if (await replayOperation(ctx, kind, input)) return { success: true };
  const task = await taskForUser(ctx, input.taskId);
  if (task.status === "done")
    await atomic(
      ctx,
      kind,
      input,
      projectGuard(ctx, task.projectId),
      { id: task.id },
      [],
    );
  else
    await setTaskStatus(
      ctx,
      {
        id: task.id,
        version: task.version,
        status: "done",
        operationId: input.operationId,
      },
      { kind, input },
    );
  return { success: true };
}
