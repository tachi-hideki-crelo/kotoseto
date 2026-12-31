import { ORPCError } from "@orpc/server";
import { idSchema, type Person } from "@taskroom/shared";
import { z } from "zod";
import type { Context, Env } from "./context";
import { profilePersonColumns, profilePersonJoins } from "./profile";
import {
  activeAttachmentLinkSql,
  attachmentCutoff,
  digest,
  rows,
  sql,
  taskForUser,
  updateTask,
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
    // Random and known only to the installation, which replaces its own key.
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
      `DELETE FROM widget_keys WHERE user_id=? AND id NOT IN (SELECT id FROM widget_keys WHERE user_id=? ORDER BY created_at DESC,id LIMIT ${KEYS_PER_USER})`,
      ctx.user.id,
      ctx.user.id,
    ),
  ]);
  if (!issued.meta.changes)
    throw new ORPCError("UNAUTHORIZED", { message: "ログインしてください" });
  return { key, expiresAt };
}

// Every reason a key does not work gives the same null.
export async function findWidgetKey(
  env: Env,
  authorization: string | null,
): Promise<{ keyId: string; user: Person } | null> {
  const key = authorization?.match(keyPattern)?.[1];
  if (!key) return null;
  const row = await env.DB.prepare(
    `SELECT k.id AS keyId,${profilePersonColumns} FROM widget_keys k JOIN user u ON u.id=k.user_id ${profilePersonJoins} WHERE k.key_hash=? AND k.expires_at>? AND u.deleted_at IS NULL AND u.suspended_at IS NULL`,
  )
    .bind(await digest(key), Date.now())
    .first<Person & { keyId: string }>();
  if (!row) return null;
  const { keyId, ...user } = row;
  return { keyId, user };
}

export async function revokeWidgetKey(env: Env, keyId: string) {
  await env.DB.prepare("DELETE FROM widget_keys WHERE id=?").bind(keyId).run();
}

// How long a widget waits between refreshes. Raising the setting lowers the
// load at once, without a new app version.
export function widgetRefreshMinutes(env: Env): number {
  const minutes = Number(env.WIDGET_REFRESH_MINUTES ?? "60");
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

// Changes the status only; everything else stays as it is on the server.
export async function completeWidgetTask(
  ctx: Context,
  input: z.infer<typeof widgetCompletionSchema>,
) {
  const task = await taskForUser(ctx, input.taskId);
  // Also the answer to a repeated request whose first response was lost.
  if (task.status === "done") return { success: true };
  const attachments = await rows<{ id: string }>(
    ctx,
    // The files the app would send back: the ones still available on the task.
    `SELECT a.id FROM attachments a JOIN attachment_links l ON l.attachment_id=a.id WHERE a.project_id=? AND l.target_type='task' AND l.target_id=? AND a.ready=1 AND ${activeAttachmentLinkSql}`,
    task.projectId,
    task.id,
    attachmentCutoff(),
    attachmentCutoff(),
  );
  await updateTask(ctx, {
    id: task.id,
    version: task.version,
    operationId: input.operationId,
    title: task.title,
    description: task.description,
    status: "done",
    priority: task.priority,
    assigneeId: task.assigneeId,
    dueDate: task.dueDate,
    dueAt: task.dueAt,
    attachmentIds: attachments.map((item) => item.id),
  });
  return { success: true };
}
