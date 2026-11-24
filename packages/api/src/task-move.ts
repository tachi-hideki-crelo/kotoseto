import { ORPCError } from "@orpc/server";
import type { Context } from "./context";
import { sql } from "./services";
import {
  hostLimitSql,
  hostUsageCutoff,
  hostUsageSql,
  storageTotalLimit,
  totalUsageSql,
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
    if (!shared) {
      plan.ids.push(id);
      plan.moved.push(id);
      plan.movedBytes += file.size;
      continue;
    }
    await copyAttachment(ctx, file, to, (copy) => {
      plan.ids.push(copy);
      plan.copies.push({ from: id, to: copy });
    });
  }
  if (plan.movedBytes > 0 && !(await fitsDestination(ctx, from, to, plan)))
    throw new ORPCError("FORBIDDEN", {
      message:
        "移動先のプロジェクトのホストの添付の容量が上限に達しているため、移動できません",
    });
}

// Removes copies of a move that did not commit (they are still ready=0), so
// they do not count against the new host until the daily cleanup. A copy of
// a move that did commit is ready=1 and is never touched here. An object
// whose R2 delete fails, or that a failed put left behind, has no row
// pointing at it any more and is left for the daily cleanup of unlinked files.
export async function discardCopies(ctx: Context, plan: AttachmentMovePlan) {
  for (const { to: id } of plan.copies) {
    try {
      const row = await sql(
        ctx,
        "DELETE FROM attachments WHERE id=? AND ready=0 RETURNING object_key AS objectKey",
        id,
      ).first<{ objectKey: string }>();
      if (row) await ctx.env.FILES.delete(row.objectKey);
    } catch {
      // Left for the daily cleanup of unlinked attachments.
      console.warn(JSON.stringify({ event: "task_move_copy_cleanup_failed" }));
    }
  }
}

// Bytes changing project only count against the new host when the host differs.
export function movedBytesGuard(from: string, to: string, bytes: number) {
  return {
    query: `(${hostOf} IS NOT NULL AND (${hostOf}=${hostOf} OR ${hostUsageSql(hostOf)}+?<=${hostLimitSql(hostOf)}))`,
    values: [to, to, from, to, hostUsageCutoff(), bytes, to] as unknown[],
  };
}

async function fitsDestination(
  ctx: Context,
  from: string,
  to: string,
  plan: AttachmentMovePlan,
) {
  const guard = movedBytesGuard(from, to, plan.movedBytes);
  return Boolean(
    await sql(ctx, `SELECT 1 WHERE ${guard.query}`, ...guard.values).first(),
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
    `INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) SELECT ?,?,?,?,?,?,?,?,0,? WHERE ${hostOf} IS NOT NULL AND ${hostUsageSql(hostOf)}+?<=${hostLimitSql(hostOf)} AND ${totalUsageSql}+?<=? AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)`,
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
  if (!reservation.meta.changes)
    throw new ORPCError("FORBIDDEN", {
      message:
        "移動先のプロジェクトのホストの添付の容量が上限に達しているため、移動できません",
    });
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
  taskId: string,
  from: string,
  to: string,
  plan: AttachmentMovePlan,
) {
  const bytes =
    plan.movedBytes > 0
      ? movedBytesGuard(from, to, plan.movedBytes)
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
