import type { Env } from "@taskroom/api/context";

export async function cleanupDeletedFiles(env: Env) {
  try {
    const pending = await env.DB.prepare(
      "SELECT object_key AS objectKey FROM file_deletions q WHERE NOT EXISTS(SELECT 1 FROM attachments a WHERE a.object_key=q.object_key AND a.ready=1) ORDER BY q.created_at,q.object_key LIMIT 20",
    ).all<{ objectKey: string }>();
    const keys = pending.results.map((row) => row.objectKey);
    if (!keys.length) return 0;
    // Keep the durable keys until R2 has confirmed deletion. Retrying a key
    // whose object was already removed is safe after a DB/network failure.
    await env.FILES.delete(keys);
    const marks = keys.map(() => "?").join(",");
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM attachments WHERE object_key IN (${marks}) AND ready!=1`,
      ).bind(...keys),
      env.DB.prepare(
        `DELETE FROM file_deletions WHERE object_key IN (${marks})`,
      ).bind(...keys),
    ]);
    console.info(
      JSON.stringify({
        event: "file_deletion_cleanup_completed",
        deletedObjects: keys.length,
      }),
    );
    return keys.length;
  } catch {
    throw new Error("FileDeletionCleanupFailed");
  }
}
