import type { Context } from "./context";
import {
  atomic,
  member,
  notify,
  projectGuard,
  sql,
  taskForUser,
} from "./services";

type Target = { projectId: string } | { taskId: string };
async function resolve(ctx: Context, target: Target) {
  if ("taskId" in target) {
    const task = await taskForUser(ctx, target.taskId);
    return { projectId: task.projectId, taskId: task.id };
  }
  await member(ctx, target.projectId);
  return { projectId: target.projectId, taskId: null };
}

export async function readCompletionPreference(ctx: Context, target: Target) {
  const { projectId, taskId } = await resolve(ctx, target);
  const project = await sql(
    ctx,
    "SELECT enabled,version FROM project_completion_preferences WHERE user_id=? AND project_id=?",
    ctx.user.id,
    projectId,
  ).first<{ enabled: number; version: number }>();
  const task = taskId
    ? await sql(
        ctx,
        "SELECT enabled,version FROM task_completion_preferences WHERE user_id=? AND task_id=? AND project_id=?",
        ctx.user.id,
        taskId,
        projectId,
      ).first<{ enabled: number; version: number }>()
    : null;
  return {
    enabled: Boolean(task?.enabled ?? project?.enabled ?? 0),
    inherited: Boolean(taskId && !task),
    projectEnabled: Boolean(project?.enabled ?? 0),
    version: taskId ? (task?.version ?? 0) : (project?.version ?? 0),
  };
}

export async function saveCompletionPreference(
  ctx: Context,
  input: Target & { enabled: boolean; version: number; operationId: string },
) {
  const { projectId, taskId } = await resolve(ctx, input);
  const guard = projectGuard(ctx, projectId);
  const table = taskId
    ? "task_completion_preferences"
    : "project_completion_preferences";
  const column = taskId ? "task_id" : "project_id";
  const id = taskId ?? projectId;
  guard.query += ` AND COALESCE((SELECT version FROM ${table} WHERE user_id=? AND ${column}=?),0)=?`;
  guard.values.push(ctx.user.id, id, input.version);
  if (taskId) {
    guard.query +=
      " AND EXISTS(SELECT 1 FROM tasks WHERE id=? AND project_id=?)";
    guard.values.push(taskId, projectId);
  }
  const now = new Date().toISOString();
  const result = await atomic(
    ctx,
    taskId ? "notification.completionTask" : "notification.completionProject",
    input,
    guard,
    { enabled: input.enabled, version: input.version + 1 },
    [
      taskId
        ? sql(
            ctx,
            "INSERT INTO task_completion_preferences(user_id,task_id,project_id,enabled,version,updated_at) VALUES(?,?,?,?,1,?) ON CONFLICT(user_id,task_id) DO UPDATE SET enabled=excluded.enabled,version=version+1,updated_at=excluded.updated_at",
            ctx.user.id,
            taskId,
            projectId,
            input.enabled ? 1 : 0,
            now,
          )
        : sql(
            ctx,
            "INSERT INTO project_completion_preferences(user_id,project_id,enabled,version,updated_at) VALUES(?,?,?,1,?) ON CONFLICT(user_id,project_id) DO UPDATE SET enabled=excluded.enabled,version=version+1,updated_at=excluded.updated_at",
            ctx.user.id,
            projectId,
            input.enabled ? 1 : 0,
            now,
          ),
    ],
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}

export function completionNotice(
  ctx: Context,
  task: { id: string; projectId: string; title: string },
  operationId: string,
  now: string,
) {
  return sql(
    ctx,
    `INSERT INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at,actor_id)
     SELECT lower(hex(randomblob(16))),m.user_id,m.project_id,'completion',?,?, 'completion:'||?||':'||m.user_id,?,?
     FROM project_members m
     LEFT JOIN project_completion_preferences p ON p.user_id=m.user_id AND p.project_id=m.project_id
     LEFT JOIN task_completion_preferences t ON t.user_id=m.user_id AND t.task_id=? AND t.project_id=m.project_id
     WHERE m.project_id=? AND m.user_id!=? AND COALESCE(t.enabled,p.enabled,0)=1
     AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=m.user_id AND b.blocked_id=?)`,
    task.id,
    `${ctx.user.name}さんが「${task.title}」を完了しました`,
    operationId,
    now,
    ctx.user.id,
    task.id,
    task.projectId,
    ctx.user.id,
    ctx.user.id,
  );
}
