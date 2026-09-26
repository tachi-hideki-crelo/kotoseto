import type { Env } from "@taskroom/api/context";

export async function reminders(env: Env, now = new Date()) {
  const due = await env.DB.prepare(
    "SELECT t.id,t.project_id,t.assignee_id,t.title,t.remind_at FROM tasks t JOIN project_members m ON m.project_id=t.project_id AND m.user_id=t.assignee_id WHERE t.status!='done' AND t.remind_at<=? AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.event_key='due:'||t.id||':'||t.assignee_id||':'||t.remind_at) LIMIT 100",
  )
    .bind(now.toISOString())
    .all<{
      id: string;
      project_id: string;
      assignee_id: string;
      title: string;
      remind_at: string;
    }>();
  if (due.results.length)
    await env.DB.batch(
      due.results.map((t) =>
        env.DB.prepare(
          "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) SELECT ?,?,?,'due',?,?,?,? WHERE EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)",
        ).bind(
          crypto.randomUUID(),
          t.assignee_id,
          t.project_id,
          t.id,
          t.title,
          `due:${t.id}:${t.assignee_id}:${t.remind_at}`,
          now.toISOString(),
          t.project_id,
          t.assignee_id,
        ),
      ),
    );
  for (const projectId of new Set(due.results.map((t) => t.project_id)))
    await env.SYNC.get(env.SYNC.idFromName(projectId)).fetch(
      "https://sync.internal/publish",
      { method: "POST" },
    );
  await env.DB.prepare("DELETE FROM request_limits WHERE expires_at<?")
    .bind(now.getTime())
    .run();
  return due.results.length;
}
export async function cleanupAttachments(env: Env) {
  const old = await env.DB.prepare(
    "SELECT id,object_key FROM attachments a WHERE created_at<? AND NOT EXISTS(SELECT 1 FROM attachment_links l WHERE l.attachment_id=a.id) LIMIT 10",
  )
    .bind(new Date(Date.now() - 86400000).toISOString())
    .all<{ id: string; object_key: string }>();
  for (const file of old.results) {
    // Claim in D1 before deleting R2. Task/message writes recheck ready=1 in their batch.
    const claimed = await env.DB.prepare(
      "UPDATE attachments SET ready=2 WHERE id=? AND NOT EXISTS(SELECT 1 FROM attachment_links WHERE attachment_id=?) RETURNING id",
    )
      .bind(file.id, file.id)
      .first();
    if (!claimed) continue;
    await env.FILES.delete(file.object_key);
    await env.DB.prepare("DELETE FROM attachments WHERE id=? AND ready=2")
      .bind(file.id)
      .run();
  }
}
export async function storeBackup(
  bucket: R2Bucket,
  key: string,
  body: ReadableStream<Uint8Array>,
) {
  // Multipart keeps SQL exports bounded in memory and supports unknown-length HTTP streams.
  const size = 16 * 1024 * 1024,
    buffer = new Uint8Array(size),
    reader = body.getReader();
  let used = 0,
    total = 0,
    upload: R2MultipartUpload | undefined;
  const parts: R2UploadedPart[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      for (let offset = 0; offset < value.byteLength; ) {
        const length = Math.min(size - used, value.byteLength - offset);
        buffer.set(value.subarray(offset, offset + length), used);
        used += length;
        offset += length;
        if (used === size) {
          upload ??= await bucket.createMultipartUpload(key, {
            httpMetadata: { contentType: "application/sql" },
          });
          parts.push(await upload.uploadPart(parts.length + 1, buffer));
          used = 0;
        }
      }
    }
    if (!total) throw new Error("BackupEmptyExport");
    if (upload) {
      if (used)
        parts.push(
          await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)),
        );
      await upload.complete(parts);
    } else
      await bucket.put(key, buffer.subarray(0, used), {
        httpMetadata: { contentType: "application/sql" },
      });
  } catch (error) {
    await reader
      .cancel()
      .catch(() =>
        console.warn(JSON.stringify({ event: "backup_stream_cancel_failed" })),
      );
    if (upload)
      await upload
        .abort()
        .catch(() =>
          console.warn(
            JSON.stringify({ event: "backup_multipart_abort_failed" }),
          ),
        );
    throw error;
  } finally {
    reader.releaseLock();
  }
}
export async function backup(env: Env) {
  if (
    !env.BACKUP_API_TOKEN ||
    !env.CLOUDFLARE_ACCOUNT_ID ||
    !env.D1_DATABASE_ID
  )
    throw new Error("BackupConfigurationMissing");
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/d1/database/${encodeURIComponent(env.D1_DATABASE_ID)}/export`;
  let bookmark: string | undefined;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(20000),
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.BACKUP_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        output_format: "polling",
        ...(bookmark ? { current_bookmark: bookmark } : {}),
      }),
    });
    if (!response.ok) throw new Error(`BackupExportHTTP${response.status}`);
    const json = (await response.json()) as {
      success: boolean;
      result: {
        at_bookmark?: string;
        status?: string;
        result?: { signed_url?: string };
      };
    };
    if (!json.success || json.result.status === "error")
      throw new Error("BackupExportFailed");
    const url = json.result.result?.signed_url;
    if (json.result.status === "complete" && url) {
      if (new URL(url).protocol !== "https:")
        throw new Error("BackupInvalidDownloadURL");
      const download = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      if (!download.ok || !download.body)
        throw new Error("BackupDownloadFailed");
      await storeBackup(
        env.BACKUPS,
        `daily/${new Date().toISOString().slice(0, 10)}.sql`,
        download.body,
      );
      const all = await env.BACKUPS.list({ prefix: "daily/" });
      const stale = all.objects
        .map((o) => o.key)
        .sort()
        .reverse()
        .slice(7);
      if (stale.length) await env.BACKUPS.delete(stale);
      console.info(JSON.stringify({ event: "backup_completed" }));
      return;
    }
    bookmark = json.result.at_bookmark;
    if (!bookmark) throw new Error("BackupMissingBookmark");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("BackupExportTimeout");
}
