import { ORPCError } from "@orpc/server";
import type { Context, Env } from "@taskroom/api/context";
import { sql } from "@taskroom/api/services";
import { storageTotalLimit, totalUsageSql } from "@taskroom/api/storage";
import {
  AVATAR_MIMES,
  MAX_AVATAR_SIZE,
  matchesFileSignature,
} from "@taskroom/shared";
import { z } from "zod";
import { readLimited } from "./files";

const AVATAR_USER_LIMIT_BYTES = 20 * 1024 * 1024;

export async function uploadAvatar(ctx: Context) {
  const id = z.uuid().parse(ctx.request.headers.get("X-Upload-Id"));
  const mime = z
    .enum(AVATAR_MIMES)
    .parse(ctx.request.headers.get("Content-Type")?.split(";")[0]);
  const bytes = await readLimited(
    ctx.request,
    MAX_AVATAR_SIZE,
    "アイコン画像は2MBまでです",
  );
  if (!bytes.length || !matchesFileSignature(mime, bytes))
    throw new ORPCError("BAD_REQUEST", {
      message: "JPEG・PNG・WebPの画像を選択してください",
    });
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  const existing = () =>
    sql(
      ctx,
      "SELECT user_id AS userId,hash,mime,ready FROM profile_avatars WHERE id=?",
      id,
    ).first<{ userId: string; hash: string; mime: string; ready: number }>();
  const replay = (
    previous: NonNullable<Awaited<ReturnType<typeof existing>>>,
  ) => {
    if (
      previous.userId !== ctx.user.id ||
      previous.hash !== hash ||
      previous.mime !== mime ||
      previous.ready !== 1
    )
      throw new ORPCError("CONFLICT", {
        message: "画像の処理中です。少し待って選び直してください",
      });
    return { id };
  };
  const previous = await existing();
  if (previous) {
    return replay(previous);
  }
  const key = `profiles/${ctx.user.id}/${id}`;
  const totalLimit = storageTotalLimit(ctx.env);
  const reserved = await sql(
    ctx,
    `INSERT OR IGNORE INTO profile_avatars(id,user_id,mime,size,object_key,hash,ready,created_at)
    SELECT ?,?,?,?,?,?,0,? WHERE
    (SELECT COALESCE(SUM(size),0) FROM profile_avatars WHERE user_id=?)+?<=?
    AND ${totalUsageSql}+?<=?`,
    id,
    ctx.user.id,
    mime,
    bytes.length,
    key,
    hash,
    new Date().toISOString(),
    ctx.user.id,
    bytes.length,
    AVATAR_USER_LIMIT_BYTES,
    bytes.length,
    totalLimit,
  ).run();
  if (!reserved.meta.changes) {
    const concurrent = await existing();
    if (concurrent) return replay(concurrent);
    // Same cause check as attachments: log only when the app-wide total is
    // what refused the reservation (not the per-user avatar quota).
    const usage = await sql(
      ctx,
      `SELECT (SELECT COALESCE(SUM(size),0) FROM profile_avatars WHERE user_id=?) AS own, ${totalUsageSql} AS total`,
      ctx.user.id,
    ).first<{ own: number; total: number }>();
    if (
      Number(usage?.own ?? 0) + bytes.length <= AVATAR_USER_LIMIT_BYTES &&
      Number(usage?.total ?? 0) + bytes.length > totalLimit
    )
      console.error(JSON.stringify({ event: "storage_total_limit" }));
    throw new ORPCError("PAYLOAD_TOO_LARGE", {
      message: "画像の保管上限に達しました。時間をおいて再試行してください",
    });
  }
  try {
    await ctx.env.FILES.put(key, bytes, {
      httpMetadata: { contentType: mime },
    });
    const finalized = await sql(
      ctx,
      "UPDATE profile_avatars SET ready=1 WHERE id=? AND user_id=? AND ready=0",
      id,
      ctx.user.id,
    ).run();
    if (!finalized.meta.changes)
      throw new ORPCError("CONFLICT", {
        message: "画像を保存できませんでした。選び直してください",
      });
    return { id };
  } catch (cause) {
    try {
      // A D1 response can fail after the ready update commits. Never remove
      // an object another device can now select as its active photo.
      const saved = await existing();
      if (saved?.ready === 1) return replay(saved);
      await ctx.env.FILES.delete(key);
      await sql(
        ctx,
        "DELETE FROM profile_avatars WHERE id=? AND ready=0",
        id,
      ).run();
    } catch {
      console.warn(
        JSON.stringify({
          event: "profile_avatar_cleanup_failed",
          avatarId: id,
        }),
      );
    }
    throw cause;
  }
}
export async function downloadAvatar(ctx: Context, id: string) {
  const file = await sql(
    ctx,
    `SELECT a.mime,a.object_key AS objectKey FROM profile_avatars a
    JOIN user_profiles p ON p.avatar_id=a.id AND p.user_id=a.user_id WHERE a.id=? AND a.ready=1
    AND (a.user_id=? OR EXISTS(SELECT 1 FROM project_members mine JOIN project_members peer ON peer.project_id=mine.project_id WHERE mine.user_id=? AND peer.user_id=a.user_id)
      OR EXISTS(SELECT 1 FROM friends f WHERE f.user_id=? AND f.contact_user_id=a.user_id)
      OR EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=a.user_id)
      OR EXISTS(SELECT 1 FROM invitations i WHERE i.inviter_id=a.user_id AND lower(i.email)=? AND i.revoked=0 AND i.accepted_by IS NULL AND i.expires_at>?))`,
    id,
    ctx.user.id,
    ctx.user.id,
    ctx.user.id,
    ctx.user.id,
    ctx.user.email.toLowerCase(),
    new Date().toISOString(),
  ).first<{ mime: string; objectKey: string }>();
  if (!file) throw new ORPCError("NOT_FOUND");
  const object = await ctx.env.FILES.get(file.objectKey);
  if (!object) throw new ORPCError("NOT_FOUND");
  return new Response(object.body, {
    headers: {
      "Content-Type": file.mime,
      "Content-Length": String(object.size),
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
export async function cleanupProfileAvatars(env: Env, now = new Date()) {
  // 11 D1 queries at most: the other daily steps (closed reports included)
  // consume at most 37 (48 in all).
  // Keep the combined maintenance invocation within the free-tier limit of 50.
  const old =
    await env.DB.prepare(`SELECT a.id,a.object_key FROM profile_avatars a
    WHERE a.created_at<? AND NOT EXISTS(SELECT 1 FROM user_profiles p WHERE p.avatar_id=a.id)
    ORDER BY a.created_at,a.id LIMIT 5`)
      .bind(new Date(now.getTime() - 86400000).toISOString())
      .all<{ id: string; object_key: string }>();
  let failed = false;
  let deleted = 0;
  for (const file of old.results) {
    try {
      const claimed = await env.DB.prepare(
        "UPDATE profile_avatars SET ready=2 WHERE id=? AND NOT EXISTS(SELECT 1 FROM user_profiles WHERE avatar_id=?) RETURNING id",
      )
        .bind(file.id, file.id)
        .first();
      if (!claimed) continue;
      await env.FILES.delete(file.object_key);
      await env.DB.prepare("DELETE FROM profile_avatars WHERE id=? AND ready=2")
        .bind(file.id)
        .run();
      deleted++;
    } catch {
      failed = true;
      console.warn(
        JSON.stringify({
          event: "profile_avatar_cleanup_failed",
          avatarId: file.id,
        }),
      );
    }
  }
  console.info(
    JSON.stringify({
      event: "profile_avatar_cleanup_completed",
      deletedObjects: deleted,
      possibleBacklog: old.results.length === 5,
    }),
  );
  if (failed) throw new Error("ProfileAvatarCleanupFailed");
}
