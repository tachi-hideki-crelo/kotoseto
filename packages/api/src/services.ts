import { ORPCError } from "@orpc/server";
import { tasks as taskTable } from "@taskroom/db/schema/app";
import {
  ATTACHMENT_RETENTION_MS,
  type Attachment,
  DEFAULT_LAYOUT,
  layoutSchema,
  type Message,
  type Notification,
  type Person,
  type Project,
  reminderTime,
  type Snapshot,
  type Task,
  type TaskFields,
  UNUSED_ATTACHMENT_RETENTION_MS,
} from "@taskroom/shared";
import { inArray } from "drizzle-orm";
import type { Context } from "./context";

export const taskColumns =
  "id, project_id AS projectId, title, description, status, priority, assignee_id AS assigneeId, due_date AS dueDate, due_at AS dueAt, version, source_message_id AS sourceMessageId, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt";
export const activeAttachmentLinkSql = `(
  (l.target_type='message' AND EXISTS(SELECT 1 FROM messages m WHERE m.id=l.target_id AND m.created_at>?))
  OR (l.target_type='task' AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=l.target_id AND (t.status!='done' OR COALESCE(t.completed_at,t.updated_at)>?)))
)`;
export const accessibleAttachmentSql = `(
  (a.uploader_id=? AND a.created_at>? AND NOT EXISTS(SELECT 1 FROM attachment_links other WHERE other.attachment_id=a.id))
  OR EXISTS(SELECT 1 FROM attachment_links l WHERE l.attachment_id=a.id AND ${activeAttachmentLinkSql})
)`;
export function attachmentCutoff(now = new Date()): string {
  return new Date(now.getTime() - ATTACHMENT_RETENTION_MS).toISOString();
}
export function accessibleAttachmentValues(userId: string, now = new Date()) {
  const cutoff = attachmentCutoff(now);
  return [
    userId,
    new Date(now.getTime() - UNUSED_ATTACHMENT_RETENTION_MS).toISOString(),
    cutoff,
    cutoff,
  ];
}
export function sql(ctx: Context, text: string, ...values: unknown[]) {
  return ctx.env.DB.prepare(text).bind(...values);
}
export async function rows<T>(
  ctx: Context,
  text: string,
  ...values: unknown[]
): Promise<T[]> {
  return (await sql(ctx, text, ...values).all<T>()).results;
}
export async function member(ctx: Context, projectId: string, admin = false) {
  const row = await sql(
    ctx,
    "SELECT p.id, p.workspace_id AS workspaceId, m.role FROM projects p JOIN project_members m ON m.project_id=p.id WHERE p.id=? AND m.user_id=?",
    projectId,
    ctx.user.id,
  ).first<{ id: string; workspaceId: string; role: string }>();
  if (!row || (admin && row.role !== "admin"))
    throw new ORPCError("FORBIDDEN", {
      message: "このプロジェクトへアクセスできません",
    });
  return row;
}
export async function taskForUser(ctx: Context, id: string) {
  const task = await sql(
    ctx,
    `SELECT ${taskColumns} FROM tasks WHERE id=?`,
    id,
  ).first<Task>();
  if (!task)
    throw new ORPCError("NOT_FOUND", { message: "タスクが見つかりません" });
  await member(ctx, task.projectId);
  return task;
}
export async function digest(value: string): Promise<string> {
  const buffer = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(buffer), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
export function projectGuard(ctx: Context, projectId: string, admin = false) {
  return {
    query: `EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?${admin ? " AND role='admin'" : ""})`,
    values: [projectId, ctx.user.id] as unknown[],
  };
}
export function writeGuard(
  ctx: Context,
  projectId: string,
  attachmentIds: string[],
  memberIds: string[] = [],
) {
  const guard = projectGuard(ctx, projectId);
  if (attachmentIds.length) {
    guard.query += ` AND (SELECT COUNT(*) FROM attachments a WHERE a.id IN (${attachmentIds.map(() => "?").join(",")}) AND a.project_id=? AND a.ready=1 AND ${accessibleAttachmentSql})=?`;
    guard.values.push(
      ...attachmentIds,
      projectId,
      ...accessibleAttachmentValues(ctx.user.id),
      attachmentIds.length,
    );
  }
  for (const id of new Set(memberIds)) {
    guard.query +=
      " AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)";
    guard.values.push(projectId, id);
  }
  return guard;
}
export function notify(ctx: Context, scope: string) {
  ctx.waitUntil(
    ctx.env.SYNC.get(ctx.env.SYNC.idFromName(scope))
      .fetch("https://sync.internal/publish", { method: "POST" })
      .then((response) => {
        if (!response.ok) throw new Error("SyncUnavailable");
      })
      .catch(() => {
        console.warn(JSON.stringify({ event: "sync_delivery_failed", scope }));
      }),
  );
}
export async function atomic<T>(
  ctx: Context,
  kind: string,
  input: { operationId: string },
  guard: { query: string; values: unknown[] },
  result: T,
  statements: D1PreparedStatement[],
  checkAffectedAfterFirst = false,
): Promise<T> {
  const fingerprint = await digest(JSON.stringify(input));
  const replay = async () => {
    const previous = await sql(
      ctx,
      "SELECT user_id AS userId, kind, fingerprint, result FROM operations WHERE id=?",
      input.operationId,
    ).first<{
      userId: string;
      kind: string;
      fingerprint: string;
      result: string;
    }>();
    if (!previous) return null;
    if (
      previous.userId !== ctx.user.id ||
      previous.kind !== kind ||
      previous.fingerprint !== fingerprint
    )
      throw new ORPCError("CONFLICT", {
        message: "操作IDが別の更新に使用されています",
      });
    return JSON.parse(previous.result) as T;
  };
  const prior = await replay();
  if (prior !== null) return prior;
  const work = [...statements];
  if (checkAffectedAfterFirst)
    work.splice(
      1,
      0,
      sql(
        ctx,
        "UPDATE operations SET guard=changes() WHERE id=?",
        input.operationId,
      ),
    );
  try {
    await ctx.env.DB.batch([
      sql(
        ctx,
        `INSERT INTO operations (id,user_id,kind,fingerprint,result,guard,created_at) VALUES (?,?,?,?,?,(${guard.query}),?)`,
        input.operationId,
        ctx.user.id,
        kind,
        fingerprint,
        JSON.stringify(result),
        ...guard.values,
        new Date().toISOString(),
      ),
      ...work,
    ]);
  } catch (error) {
    const concurrent = await replay();
    if (concurrent !== null) return concurrent;
    console.warn(
      JSON.stringify({
        event: "operation_failed",
        operationId: input.operationId,
        kind,
        cause:
          error instanceof Error &&
          /CHECK constraint failed/.test(error.message)
            ? "concurrent_change"
            : error instanceof Error &&
                /UNIQUE constraint failed/.test(error.message)
              ? "duplicate_key"
              : "storage_failure",
      }),
    );
    if (
      error instanceof Error &&
      /CHECK constraint failed|guard/.test(error.message)
    )
      throw new ORPCError("CONFLICT", {
        message:
          "別の端末で更新されたか、アクセス権が変更されました。最新の内容を確認してください。",
      });
    throw error;
  }
  return result;
}
export async function bootstrapOwner(ctx: Context) {
  if (
    !ctx.env.OWNER_EMAIL ||
    ctx.user.email.toLowerCase() !== ctx.env.OWNER_EMAIL.toLowerCase()
  )
    return;
  const workspaceId = "workspace-main";
  await ctx.env.DB.batch([
    sql(
      ctx,
      "INSERT OR IGNORE INTO workspaces(id,name,owner_id) VALUES(?,?,?)",
      workspaceId,
      "チームのワークスペース",
      ctx.user.id,
    ),
    sql(
      ctx,
      "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) SELECT id,? FROM workspaces WHERE id=? AND owner_id=?",
      ctx.user.id,
      workspaceId,
      ctx.user.id,
    ),
  ]);
}
export async function snapshot(ctx: Context): Promise<Snapshot> {
  await bootstrapOwner(ctx);
  const projects = await rows<Project>(
    ctx,
    "SELECT p.id,p.workspace_id AS workspaceId,p.name,p.description,p.color,p.created_at AS createdAt,m.role FROM projects p JOIN project_members m ON m.project_id=p.id WHERE m.user_id=? ORDER BY p.created_at",
    ctx.user.id,
  );
  const workspace = await sql(
    ctx,
    "SELECT w.id,w.name FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id WHERE m.user_id=? ORDER BY w.id LIMIT 1",
    ctx.user.id,
  ).first<{ id: string; name: string }>();
  const layoutRecord = workspace
    ? await sql(
        ctx,
        "SELECT data,version FROM page_layouts WHERE user_id=? AND workspace_id=?",
        ctx.user.id,
        workspace.id,
      ).first<{ data: string; version: number }>()
    : null;
  const layout = layoutRecord
    ? layoutSchema.parse(JSON.parse(layoutRecord.data))
    : structuredClone(DEFAULT_LAYOUT);
  const allowed = new Set(projects.map((p) => p.id));
  layout.views = layout.views.map((v) =>
    v.projectId && !allowed.has(v.projectId) ? { ...v, projectId: null } : v,
  );
  const base: Snapshot = {
    user: ctx.user,
    workspace,
    projects,
    people: [],
    tasks: [],
    messages: [],
    attachments: [],
    notifications: [],
    layout,
    layoutVersion: layoutRecord?.version ?? 0,
    serverTime: new Date().toISOString(),
    local: ctx.local,
    truncated: false,
  };
  if (!projects.length) return base;
  const ids = projects.map((p) => p.id),
    marks = ids.map(() => "?").join(",");
  const [tasks, people, messages, attachments, notifications] =
    await Promise.all([
      ctx.db
        .select()
        .from(taskTable)
        .where(inArray(taskTable.projectId, ids))
        .limit(2001),
      rows<Person & { projectId: string; role: string }>(
        ctx,
        `SELECT u.id,u.name,u.email,u.image,m.project_id AS projectId,m.role FROM user u JOIN project_members m ON u.id=m.user_id WHERE m.project_id IN (${marks})`,
        ...ids,
      ),
      rows<Omit<Message, "mentions"> & { mentions: string }>(
        ctx,
        `SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.mentions,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,t.id AS taskId FROM messages m LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.project_id IN (${marks}) ORDER BY m.created_at DESC,m.id DESC LIMIT 201`,
        ...ids,
      ),
      rows<Attachment>(
        ctx,
        `SELECT a.id,a.project_id AS projectId,a.name,a.mime,a.size,a.created_at AS createdAt,l.target_type AS targetType,l.target_id AS targetId FROM attachments a JOIN attachment_links l ON l.attachment_id=a.id WHERE a.project_id IN (${marks}) AND a.ready=1 AND ${activeAttachmentLinkSql}`,
        ...ids,
        attachmentCutoff(),
        attachmentCutoff(),
      ),
      rows<Notification>(
        ctx,
        `SELECT id,project_id AS projectId,kind,task_id AS taskId,message_id AS messageId,title,read_at AS readAt,created_at AS createdAt FROM notifications WHERE user_id=? AND project_id IN (${marks}) ORDER BY created_at DESC LIMIT 100`,
        ctx.user.id,
        ...ids,
      ),
    ]);
  return {
    ...base,
    tasks: tasks.slice(0, 2000),
    people,
    messages: messages
      .slice(0, 200)
      .reverse()
      .map((m) => ({ ...m, mentions: JSON.parse(m.mentions) as string[] })),
    attachments,
    notifications,
    truncated: tasks.length > 2000 || messages.length > 200,
  };
}
async function validateAssignee(
  ctx: Context,
  projectId: string,
  id: string | null,
) {
  if (
    id &&
    !(await sql(
      ctx,
      "SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
      projectId,
      id,
    ).first())
  )
    throw new ORPCError("BAD_REQUEST", {
      message: "担当者はプロジェクトの参加者から選択してください",
    });
}
export async function validateAttachments(
  ctx: Context,
  projectId: string,
  ids: string[],
) {
  if (new Set(ids).size !== ids.length)
    throw new ORPCError("BAD_REQUEST", { message: "添付が重複しています" });
  for (const id of ids) {
    if (
      !(await sql(
        ctx,
        `SELECT a.id FROM attachments a WHERE a.id=? AND a.project_id=? AND a.ready=1 AND ${accessibleAttachmentSql}`,
        id,
        projectId,
        ...accessibleAttachmentValues(ctx.user.id),
      ).first())
    )
      throw new ORPCError("FORBIDDEN", {
        message: "添付ファイルを使用できません",
      });
  }
}
function attachmentStatements(
  ctx: Context,
  targetType: "task" | "message",
  targetId: string,
  ids: string[],
) {
  return ids.map((id) =>
    sql(
      ctx,
      "INSERT OR IGNORE INTO attachment_links(attachment_id,target_type,target_id) VALUES(?,?,?)",
      id,
      targetType,
      targetId,
    ),
  );
}
function assignment(
  ctx: Context,
  task: Task,
  operationId: string,
): D1PreparedStatement[] {
  if (!task.assigneeId || task.assigneeId === ctx.user.id) return [];
  return [
    sql(
      ctx,
      "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) VALUES(?,?,?,'assignment',?,?,?,?)",
      crypto.randomUUID(),
      task.assigneeId,
      task.projectId,
      task.id,
      task.title,
      `assignment:${operationId}`,
      task.updatedAt,
    ),
  ];
}
export async function createTask(
  ctx: Context,
  input: TaskFields & {
    projectId: string;
    operationId: string;
    sourceMessageId?: string;
  },
) {
  await member(ctx, input.projectId);
  await validateAssignee(ctx, input.projectId, input.assigneeId);
  let attachmentIds = input.attachmentIds;
  if (input.sourceMessageId) {
    const message = await sql(
      ctx,
      "SELECT id FROM messages WHERE id=? AND project_id=?",
      input.sourceMessageId,
      input.projectId,
    ).first();
    if (!message)
      throw new ORPCError("NOT_FOUND", { message: "元の投稿が見つかりません" });
    const existing = await sql(
      ctx,
      "SELECT id FROM tasks WHERE source_message_id=?",
      input.sourceMessageId,
    ).first<{ id: string }>();
    if (existing) return { id: existing.id, reused: true };
    const sourceAttachments = await rows<{ id: string }>(
      ctx,
      "SELECT l.attachment_id AS id FROM attachment_links l JOIN messages m ON m.id=l.target_id WHERE l.target_type='message' AND l.target_id=? AND m.created_at>?",
      input.sourceMessageId,
      attachmentCutoff(),
    );
    attachmentIds = [
      ...new Set([...attachmentIds, ...sourceAttachments.map((a) => a.id)]),
    ];
    if (attachmentIds.length > 5)
      throw new ORPCError("BAD_REQUEST", { message: "添付は5件までです" });
  }
  await validateAttachments(ctx, input.projectId, attachmentIds);
  const now = new Date().toISOString();
  const task: Task = {
    ...input,
    id: crypto.randomUUID(),
    version: 1,
    sourceMessageId: input.sourceMessageId ?? null,
    createdAt: now,
    updatedAt: now,
    completedAt: input.status === "done" ? now : null,
  };
  try {
    const result = await atomic(
      ctx,
      "task.create",
      input,
      writeGuard(
        ctx,
        input.projectId,
        attachmentIds,
        input.assigneeId ? [input.assigneeId] : [],
      ),
      { id: task.id, reused: false },
      [
        sql(
          ctx,
          "INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,due_date,due_at,remind_at,version,source_message_id,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)",
          task.id,
          task.projectId,
          task.title,
          task.description,
          task.status,
          task.priority,
          task.assigneeId,
          task.dueDate,
          task.dueAt,
          reminderTime(task),
          task.sourceMessageId,
          now,
          now,
          task.completedAt,
        ),
        ...attachmentStatements(ctx, "task", task.id, attachmentIds),
        ...assignment(ctx, task, input.operationId),
      ],
    );
    notify(ctx, input.projectId);
    return result;
  } catch (error) {
    if (input.sourceMessageId) {
      const existing = await sql(
        ctx,
        "SELECT id FROM tasks WHERE source_message_id=? AND project_id=?",
        input.sourceMessageId,
        input.projectId,
      ).first<{ id: string }>();
      if (existing) return { id: existing.id, reused: true };
    }
    throw error;
  }
}
export async function updateTask(
  ctx: Context,
  input: TaskFields & { id: string; version: number; operationId: string },
) {
  const previous = await taskForUser(ctx, input.id);
  await validateAssignee(ctx, previous.projectId, input.assigneeId);
  if (
    previous.status === "done" &&
    input.status === "done" &&
    (previous.completedAt ?? previous.updatedAt) <= attachmentCutoff() &&
    input.attachmentIds.length
  ) {
    const existing = await rows<{ id: string }>(
      ctx,
      "SELECT attachment_id AS id FROM attachment_links WHERE target_type='task' AND target_id=?",
      input.id,
    );
    const existingIds = new Set(existing.map((item) => item.id));
    if (input.attachmentIds.some((id) => !existingIds.has(id)))
      throw new ORPCError("BAD_REQUEST", {
        message:
          "完了から7日を過ぎたタスクへ添付するには、タスクを再開してください",
      });
  }
  await validateAttachments(ctx, previous.projectId, input.attachmentIds);
  const updated = {
    ...previous,
    ...input,
    version: input.version + 1,
    updatedAt: new Date().toISOString(),
  };
  const completedAt =
    input.status === "done"
      ? previous.status === "done"
        ? (previous.completedAt ?? previous.updatedAt)
        : updated.updatedAt
      : null;
  updated.completedAt = completedAt;
  const result = await atomic(
    ctx,
    "task.update",
    input,
    writeGuard(
      ctx,
      previous.projectId,
      input.attachmentIds,
      input.assigneeId ? [input.assigneeId] : [],
    ),
    { id: input.id, version: updated.version },
    [
      sql(
        ctx,
        "UPDATE tasks SET title=?,description=?,status=?,priority=?,assignee_id=?,due_date=?,due_at=?,remind_at=?,version=version+1,updated_at=?,completed_at=? WHERE id=? AND version=?",
        input.title,
        input.description,
        input.status,
        input.priority,
        input.assigneeId,
        input.dueDate,
        input.dueAt,
        reminderTime(input),
        updated.updatedAt,
        completedAt,
        input.id,
        input.version,
      ),
      sql(
        ctx,
        "DELETE FROM attachment_links WHERE target_type='task' AND target_id=?",
        input.id,
      ),
      ...attachmentStatements(ctx, "task", input.id, input.attachmentIds),
      ...(previous.assigneeId !== input.assigneeId
        ? assignment(ctx, updated, input.operationId)
        : []),
    ],
    true,
  );
  notify(ctx, previous.projectId);
  return result;
}
export async function deleteTask(
  ctx: Context,
  input: { id: string; version: number; operationId: string },
) {
  // Resolve replay before the deleted resource lookup, but retain membership authorization.
  const op = await sql(
    ctx,
    "SELECT result FROM operations WHERE id=? AND user_id=? AND kind='task.delete'",
    input.operationId,
    ctx.user.id,
  ).first<{ result: string }>();
  if (op) {
    const prior = JSON.parse(op.result) as {
      projectId: string;
      deleted: boolean;
    };
    await member(ctx, prior.projectId);
    return atomic(
      ctx,
      "task.delete",
      input,
      projectGuard(ctx, prior.projectId),
      prior,
      [],
    );
  }
  const task = await taskForUser(ctx, input.id);
  const result = await atomic(
    ctx,
    "task.delete",
    input,
    projectGuard(ctx, task.projectId),
    { projectId: task.projectId, deleted: true },
    [
      sql(
        ctx,
        "DELETE FROM tasks WHERE id=? AND version=?",
        input.id,
        input.version,
      ),
      sql(
        ctx,
        "DELETE FROM attachment_links WHERE target_type='task' AND target_id=?",
        input.id,
      ),
      sql(ctx, "DELETE FROM notifications WHERE task_id=?", input.id),
    ],
    true,
  );
  notify(ctx, task.projectId);
  return result;
}
export async function createMessage(
  ctx: Context,
  input: {
    projectId: string;
    body: string;
    mentions: string[];
    attachmentIds: string[];
    operationId: string;
  },
) {
  await member(ctx, input.projectId);
  await validateAttachments(ctx, input.projectId, input.attachmentIds);
  for (const id of input.mentions)
    await validateAssignee(ctx, input.projectId, id);
  const id = crypto.randomUUID(),
    now = new Date().toISOString();
  const result = await atomic(
    ctx,
    "message.create",
    input,
    writeGuard(ctx, input.projectId, input.attachmentIds, input.mentions),
    { id },
    [
      sql(
        ctx,
        "INSERT INTO messages(id,project_id,author_id,body,mentions,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        id,
        input.projectId,
        ctx.user.id,
        input.body,
        JSON.stringify([...new Set(input.mentions)]),
        now,
        now,
      ),
      ...attachmentStatements(ctx, "message", id, input.attachmentIds),
      ...[...new Set(input.mentions)]
        .filter((u) => u !== ctx.user.id)
        .map((u) =>
          sql(
            ctx,
            "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,message_id,title,event_key,created_at) VALUES(?,?,?,'mention',?,?,?,?)",
            crypto.randomUUID(),
            u,
            input.projectId,
            id,
            `${ctx.user.name}さんからメンション`,
            `mention:${id}:${u}`,
            now,
          ),
        ),
    ],
  );
  notify(ctx, input.projectId);
  return result;
}
export async function editMessage(
  ctx: Context,
  input: { id: string; body: string; version: number; operationId: string },
) {
  const message = await sql(
    ctx,
    "SELECT project_id AS projectId,author_id AS authorId FROM messages WHERE id=?",
    input.id,
  ).first<{ projectId: string; authorId: string }>();
  if (!message) throw new ORPCError("NOT_FOUND");
  const membership = await member(ctx, message.projectId);
  if (message.authorId !== ctx.user.id && membership.role !== "admin")
    throw new ORPCError("FORBIDDEN");
  const result = await atomic(
    ctx,
    "message.edit",
    input,
    projectGuard(ctx, message.projectId, message.authorId !== ctx.user.id),
    { id: input.id },
    [
      sql(
        ctx,
        "UPDATE messages SET body=?,version=version+1,updated_at=? WHERE id=? AND version=?",
        input.body,
        new Date().toISOString(),
        input.id,
        input.version,
      ),
    ],
    true,
  );
  notify(ctx, message.projectId);
  return result;
}
