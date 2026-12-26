import { ORPCError } from "@orpc/server";
import type { Context } from "@taskroom/api/context";
import {
  accessibleAttachmentSql,
  accessibleAttachmentValues,
  member,
  sql,
} from "@taskroom/api/services";
import {
  hostLimitSql,
  hostStorageError,
  hostUsageCutoff,
  hostUsageSql,
  storageTotalLimit,
  totalUsageSql,
  uploadBlock,
} from "@taskroom/api/storage";
import {
  ALLOWED_MIMES,
  formatStorageBytes,
  MAX_FILE_SIZE,
  matchesFileSignature,
  safeFileName,
} from "@taskroom/shared";

export async function readLimited(
  request: Request,
  max: number,
  message = "ファイルは20MBまでです",
): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(request.headers.get("Content-Length")) > max)
    throw new ORPCError("PAYLOAD_TOO_LARGE", {
      message,
    });
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      await reader.cancel();
      throw new ORPCError("PAYLOAD_TOO_LARGE", {
        message: "容量の上限を超えています",
      });
    }
    chunks.push(value);
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
export async function upload(
  ctx: Context,
  projectId: string,
): Promise<{ id: string; name: string; size: number; mime: string }> {
  await member(ctx, projectId);
  const id = ctx.request.headers.get("X-Upload-Id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id))
    throw new ORPCError("BAD_REQUEST", { message: "アップロードIDが必要です" });
  const mime = (ctx.request.headers.get("Content-Type") ?? "").split(";")[0];
  let name: string;
  try {
    name = safeFileName(
      decodeURIComponent(ctx.request.headers.get("X-File-Name") ?? ""),
    );
  } catch {
    throw new ORPCError("BAD_REQUEST");
  }
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (!ALLOWED_MIMES[mime]?.includes(extension))
    throw new ORPCError("BAD_REQUEST", {
      message: "画像・PDF・Office文書（docx / xlsx / pptx）を選択してください",
    });
  const bytes = await readLimited(ctx.request, MAX_FILE_SIZE);
  if (!bytes.length || !matchesFileSignature(mime, bytes))
    throw new ORPCError("BAD_REQUEST", {
      message: "ファイル形式と内容が一致しません",
    });
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  type ExistingUpload = {
    uploaderId: string;
    projectId: string;
    hash: string;
    ready: number;
    name: string;
    mime: string;
    size: number;
  };
  const findExisting = () =>
    sql(
      ctx,
      "SELECT uploader_id AS uploaderId,project_id AS projectId,hash,ready,name,mime,size FROM attachments WHERE id=?",
      id,
    ).first<ExistingUpload>();
  const reuse = (existing: ExistingUpload) => {
    if (
      existing.uploaderId !== ctx.user.id ||
      existing.projectId !== projectId ||
      existing.hash !== hash ||
      existing.name !== name ||
      existing.mime !== mime
    )
      throw new ORPCError("CONFLICT");
    if (existing.ready !== 1)
      throw new ORPCError("CONFLICT", {
        message: "このファイルは処理中です。少し待って再試行してください",
      });
    return { id, name, size: bytes.length, mime };
  };
  const existing = await findExisting();
  if (existing) return reuse(existing);
  const key = `projects/${projectId}/${id}`;
  const hostOfProject = "(SELECT host_id FROM projects WHERE id=?)";
  const reserved = await sql(
    ctx,
    `INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) SELECT ?,?,?,?,?,?,?,?,0,? WHERE (SELECT host_id FROM projects WHERE id=?) IS NOT NULL AND ${hostUsageSql(hostOfProject)}+?<=${hostLimitSql(ctx.env, hostOfProject)} AND ${totalUsageSql}+?<=? AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?) AND NOT EXISTS(SELECT 1 FROM file_deletions WHERE object_key=?) ON CONFLICT(id) DO NOTHING`,
    id,
    projectId,
    ctx.user.id,
    name,
    mime,
    bytes.length,
    key,
    hash,
    new Date().toISOString(),
    projectId,
    projectId,
    hostUsageCutoff(),
    bytes.length,
    projectId,
    bytes.length,
    storageTotalLimit(ctx.env),
    projectId,
    ctx.user.id,
    key,
  ).run();
  if (!reserved.meta.changes) {
    // Another retry can reserve this ID after our first read. Recheck its
    // identity/state without touching that request's R2 object or reservation.
    const concurrent = await findExisting();
    if (concurrent) return reuse(concurrent);
    const block = await uploadBlock(ctx, projectId, bytes.length);
    let message = "保管容量の上限、またはアクセス権を確認してください";
    if (block?.reason === "no_host")
      message =
        "このプロジェクトはホストが決まっていないため、添付を追加できません";
    else if (block?.reason === "host_limit")
      throw hostStorageError(
        ctx.env,
        block,
        block.isHost
          ? `添付の容量が上限（${formatStorageBytes(block.limitBytes)}）に達しています。不要な添付を削除してください`
          : "このプロジェクトのホストの添付の容量が上限に達しています",
      );
    else if (block?.reason === "total_limit") {
      console.error(JSON.stringify({ event: "storage_total_limit" }));
      message =
        "現在アップロードを受け付けられません。時間をおいてお試しください";
    }
    throw new ORPCError("FORBIDDEN", { message });
  }
  try {
    await ctx.env.FILES.put(key, bytes, {
      httpMetadata: { contentType: mime },
    });
    const completed = await sql(
      ctx,
      "UPDATE attachments SET ready=1 WHERE id=? AND ready=0 AND EXISTS(SELECT 1 FROM project_members WHERE project_id=attachments.project_id AND user_id=?) AND NOT EXISTS(SELECT 1 FROM file_deletions WHERE object_key=attachments.object_key)",
      id,
      ctx.user.id,
    ).run();
    if (!completed.meta.changes)
      throw new ORPCError("FORBIDDEN", {
        message: "プロジェクトが削除されたか、アクセス権が変更されました",
      });
    return { id, name, size: bytes.length, mime };
  } catch (error) {
    // A DB write may commit even if its response is lost. Never remove an
    // upload that has become a live attachment in that case.
    let state: { ready: number; accessible: number } | null | undefined;
    try {
      state = await sql(
        ctx,
        "SELECT ready,EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=attachments.project_id AND m.user_id=?) AS accessible FROM attachments WHERE id=?",
        ctx.user.id,
        id,
      ).first<{ ready: number; accessible: number }>();
    } catch {
      // Unknown state is cleaned through the guarded queue after DB recovery.
    }
    if (state?.ready === 1) {
      if (state.accessible) return { id, name, size: bytes.length, mime };
      throw error;
    }
    try {
      if (state === undefined) throw new Error("UploadStateUnknown");
      await ctx.env.FILES.delete(key);
      await sql(
        ctx,
        "DELETE FROM attachments WHERE id=? AND ready!=1",
        id,
      ).run();
    } catch {
      // Project deletion may already have removed the metadata. Retain the
      // object key separately so a late upload can still be cleaned up.
      try {
        await sql(
          ctx,
          "INSERT INTO file_deletions(object_key,created_at,size) VALUES(?,?,?) ON CONFLICT(object_key) DO NOTHING",
          key,
          new Date().toISOString(),
          bytes.length,
        ).run();
      } catch {
        console.error(
          JSON.stringify({ event: "orphan_queue_failed", attachmentId: id }),
        );
      }
      console.error(
        JSON.stringify({ event: "orphan_cleanup_failed", attachmentId: id }),
      );
    }
    throw error;
  }
}
export async function download(ctx: Context, id: string): Promise<Response> {
  const file = await sql(
    ctx,
    "SELECT id,project_id AS projectId,name,mime,object_key AS objectKey FROM attachments WHERE id=? AND ready=1",
    id,
  ).first<{
    id: string;
    projectId: string;
    name: string;
    mime: string;
    objectKey: string;
  }>();
  if (!file) throw new ORPCError("NOT_FOUND");
  await member(ctx, file.projectId);
  if (
    !(await sql(
      ctx,
      `SELECT 1 FROM attachments a WHERE a.id=? AND a.ready=1 AND ${accessibleAttachmentSql}`,
      id,
      ...accessibleAttachmentValues(ctx.user.id),
    ).first())
  )
    throw new ORPCError("FORBIDDEN");
  const object = await ctx.env.FILES.get(file.objectKey);
  if (!object)
    throw new ORPCError("NOT_FOUND", { message: "ファイルが見つかりません" });
  return new Response(object.body, {
    headers: {
      "Content-Type": file.mime,
      "Content-Length": String(object.size),
      "Content-Disposition": `${file.mime.startsWith("image/") ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/'/g, "%27")}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
