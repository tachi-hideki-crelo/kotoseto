import { ORPCError } from "@orpc/server";
import { formatStorageBytes } from "@taskroom/shared";
import type { Context, Env } from "./context";
import { sql } from "./services";
import {
  hostLimitSql,
  hostStorageError,
  hostUsageCutoff,
  hostUsageSql,
  storageTotalLimit,
  totalUsageSql,
  uploadBlock,
} from "./storage";

// Moving a task to another project takes its attachments along. An attachment
// only this task uses changes project in place. One it shares with something
// else (the chat post the task was made from) must stay where it is, so the
// task gets its own copy in the new project instead.
export interface AttachmentMovePlan {
  // The task's attachment IDs after the move, in the original order.
  ids: string[];
  // Attachments that change project with the task.
  moved: string[];
  movedBytes: number;
  // Copies reserved in the new project (ready=0 until the move commits).
  copies: Array<{ from: string; to: string }>;
}

interface Stored {
  id: string;
  name: string;
  mime: string;
  size: number;
  objectKey: string;
  hash: string;
  uploaderId: string;
}

const hostOf = "(SELECT host_id FROM projects WHERE id=?)";

export async function planAttachmentMove(
  ctx: Context,
  taskId: string,
  from: string,
  to: string,
  attachmentIds: string[],
): Promise<AttachmentMovePlan> {
  const plan: AttachmentMovePlan = {
    ids: [],
    moved: [],
    movedBytes: 0,
    copies: [],
  };
  try {
    await fillPlan(ctx, plan, taskId, from, to, attachmentIds);
  } catch (error) {
    await discardCopies(ctx, plan);
    throw error;
  }
  return plan;
}

async function fillPlan(
  ctx: Context,
  plan: AttachmentMovePlan,
  taskId: string,
  from: string,
  to: string,
  attachmentIds: string[],
) {
  // First sort the files into moved and copied, and check that the moved
  // ones fit, before anything is copied.
  const files: Array<{ file: Stored; shared: boolean }> = [];
  for (const id of attachmentIds) {
    const file = await sql(
      ctx,
      "SELECT id,name,mime,size,object_key AS objectKey,hash,uploader_id AS uploaderId FROM attachments WHERE id=? AND project_id=? AND ready=1",
      id,
      from,
    ).first<Stored>();
    if (!file)
      throw new ORPCError("FORBIDDEN", {
        message: "添付ファイルを使用できません",
      });
    const shared = await sql(
      ctx,
      "SELECT 1 FROM attachment_links WHERE attachment_id=? AND NOT (target_type='task' AND target_id=?) LIMIT 1",
      id,
      taskId,
    ).first();
    files.push({ file, shared: Boolean(shared) });
  }
  const bytes = (shared: boolean) =>
    files
      .filter((item) => item.shared === shared)
      .reduce((sum, item) => sum + item.file.size, 0);
  const movedBytes = bytes(false);
  const copiedBytes = bytes(true);
  if (
    movedBytes + copiedBytes > 0 &&
    !(await fitsDestination(ctx, from, to, movedBytes, copiedBytes))
  )
    throw await moveBlocked(ctx, to, movedBytes + copiedBytes);
  for (const { file, shared } of files) {
    if (!shared) {
      plan.ids.push(file.id);
      plan.moved.push(file.id);
      plan.movedBytes += file.size;
      continue;
    }
    await copyAttachment(ctx, file, to, (copy) => {
      plan.ids.push(copy);
      plan.copies.push({ from: file.id, to: copy });
    });
  }
}

// Why the new project cannot take the files, in the words the upload uses.
async function moveBlocked(ctx: Context, to: string, size: number) {
  const block = await uploadBlock(ctx, to, size);
  const message =
    block?.reason === "no_host"
      ? "移動先のプロジェクトはホストが決まっていないため、添付ファイルを移せません"
      : block?.reason === "total_limit"
        ? "現在添付ファイルを受け付けられません。時間をおいてお試しください"
        : block?.isHost
          ? `添付の容量が上限（${formatStorageBytes(block.limitBytes)}）に達しているため、移動できません。不要な添付を削除してください`
          : "移動先のプロジェクトのホストの添付の容量が上限に達しているため、移動できません";
  if (!block)
    // Not the room: the person left the project, or it was deleted meanwhile.
    return new ORPCError("CONFLICT", {
      message:
        "移動先のプロジェクトのアクセス権が変更されたか、プロジェクトが削除されました。最新の内容を確認してください",
    });
  if (block.reason === "total_limit")
    console.error(JSON.stringify({ event: "storage_total_limit" }));
  if (block.reason === "host_limit")
    return hostStorageError(ctx.env, block, message);
  return new ORPCError("FORBIDDEN", { message });
}

// Removes copies of a move that did not commit (they are still ready=0), so
// they do not count against the new host. A copy of a move that did commit is
// ready=1 and is never touched here. The object's key is queued in
// file_deletions in the same write that drops its row, so an R2 delete that
// fails here is retried by the file deletion job instead of being lost.
export async function discardCopies(ctx: Context, plan: AttachmentMovePlan) {
  for (const { to: id } of plan.copies) {
    let objectKey: string | undefined;
    try {
      const [, removed] = await ctx.env.DB.batch([
        sql(
          ctx,
          "INSERT INTO file_deletions(object_key,created_at,size) SELECT object_key,?,size FROM attachments WHERE id=? AND ready=0 ON CONFLICT(object_key) DO NOTHING",
          new Date().toISOString(),
          id,
        ),
        sql(
          ctx,
          "DELETE FROM attachments WHERE id=? AND ready=0 RETURNING object_key AS objectKey",
          id,
        ),
      ]);
      objectKey = (removed?.results[0] as { objectKey?: string } | undefined)
        ?.objectKey;
      if (!objectKey) continue;
      await ctx.env.FILES.delete(objectKey);
      await sql(
        ctx,
        "DELETE FROM file_deletions WHERE object_key=? AND NOT EXISTS(SELECT 1 FROM attachments WHERE object_key=?)",
        objectKey,
        objectKey,
      ).run();
    } catch (error) {
      // A queued key is retried by the file deletion job; an unqueued row is
      // still an unlinked attachment, which the daily cleanup removes.
      console.warn(
        JSON.stringify({
          event: "task_move_copy_cleanup_failed",
          attachmentId: id,
          queued: Boolean(objectKey),
          cause: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  }
}

// Bytes changing project only count against the new host when the host differs.
export function movedBytesGuard(
  env: Env,
  from: string,
  to: string,
  bytes: number,
) {
  return {
    query: `(${hostOf} IS NOT NULL AND (${hostOf}=${hostOf} OR ${hostUsageSql(hostOf)}+?<=${hostLimitSql(env, hostOf)}))`,
    values: [to, to, from, to, hostUsageCutoff(), bytes, to] as unknown[],
  };
}

// Room for the whole move before anything is copied: copies always add to
// the new host; moved files add only when the host differs.
async function fitsDestination(
  ctx: Context,
  from: string,
  to: string,
  movedBytes: number,
  copiedBytes: number,
) {
  return Boolean(
    await sql(
      ctx,
      `SELECT 1 WHERE ${hostOf} IS NOT NULL AND ${hostUsageSql(hostOf)}+(CASE WHEN ${hostOf}=${hostOf} THEN 0 ELSE ? END)+?<=${hostLimitSql(ctx.env, hostOf)}`,
      to,
      to,
      hostUsageCutoff(),
      to,
      from,
      movedBytes,
      copiedBytes,
      to,
    ).first(),
  );
}

async function copyAttachment(
  ctx: Context,
  file: Stored,
  to: string,
  // Called as soon as the copy is reserved, so a later failure can remove it.
  reserved: (id: string) => void,
) {
  const id = crypto.randomUUID();
  const key = `projects/${to}/${id}`;
  const reservation = await sql(
    ctx,
    `INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) SELECT ?,?,?,?,?,?,?,?,0,? WHERE ${hostOf} IS NOT NULL AND ${hostUsageSql(hostOf)}+?<=${hostLimitSql(ctx.env, hostOf)} AND ${totalUsageSql}+?<=? AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)`,
    id,
    to,
    file.uploaderId,
    file.name,
    file.mime,
    file.size,
    key,
    file.hash,
    new Date().toISOString(),
    to,
    to,
    hostUsageCutoff(),
    file.size,
    to,
    file.size,
    storageTotalLimit(ctx.env),
    to,
    ctx.user.id,
  ).run();
  if (!reservation.meta.changes) throw await moveBlocked(ctx, to, file.size);
  reserved(id);
  const source = await ctx.env.FILES.get(file.objectKey);
  if (!source)
    throw new ORPCError("NOT_FOUND", {
      message: "添付ファイルが見つからないため、移動できません",
    });
  await ctx.env.FILES.put(key, source.body, {
    httpMetadata: { contentType: file.mime },
  });
}

// Statements run with the task update when it changes project.
export function moveStatements(
  ctx: Context,
  taskId: string,
  from: string,
  to: string,
  plan: AttachmentMovePlan,
) {
  return [
    ...plan.moved.map((id) =>
      sql(
        ctx,
        "UPDATE attachments SET project_id=? WHERE id=? AND project_id=?",
        to,
        id,
        from,
      ),
    ),
    ...plan.copies.map(({ to: id }) =>
      sql(
        ctx,
        "UPDATE attachments SET ready=1 WHERE id=? AND ready=0 AND NOT EXISTS(SELECT 1 FROM file_deletions WHERE object_key=attachments.object_key)",
        id,
      ),
    ),
    // Each person's completion setting is kept only while they can see the task.
    sql(
      ctx,
      "DELETE FROM task_completion_preferences WHERE task_id=? AND NOT EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=? AND m.user_id=task_completion_preferences.user_id)",
      taskId,
      to,
    ),
    sql(
      ctx,
      "UPDATE task_completion_preferences SET project_id=? WHERE task_id=?",
      to,
      taskId,
    ),
  ];
}

// The move commits only while its copies still wait in the new project and,
// when files change host, while the new host still has room for them.
export function moveGuard(
  env: Env,
  taskId: string,
  from: string,
  to: string,
  plan: AttachmentMovePlan,
) {
  const bytes =
    plan.movedBytes > 0
      ? movedBytesGuard(env, from, to, plan.movedBytes)
      : { query: "1", values: [] as unknown[] };
  return {
    query: ` AND ${bytes.query}${plan.moved
      .map(
        // Still used by this task alone, or it would be taken from the post.
        () =>
          " AND NOT EXISTS(SELECT 1 FROM attachment_links WHERE attachment_id=? AND NOT (target_type='task' AND target_id=?))",
      )
      .join("")}${plan.copies
      .map(
        () =>
          " AND EXISTS(SELECT 1 FROM attachments WHERE id=? AND project_id=? AND ready=0)",
      )
      .join("")}`,
    values: [
      ...bytes.values,
      ...plan.moved.flatMap((id) => [id, taskId]),
      ...plan.copies.flatMap(({ to: id }) => [id, to]),
    ] as unknown[],
  };
}
