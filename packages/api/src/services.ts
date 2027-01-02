import { ORPCError } from "@orpc/server";
import { tasks as taskTable } from "@taskroom/db/schema/app";
import { taskCompletionSql } from "@taskroom/db/task-retention";
import {
  ATTACHMENT_RETENTION_MS,
  type Attachment,
  type ChatReadState,
  COMPLETED_HISTORY_PAGE_SIZE,
  DEFAULT_LAYOUT,
  layoutSchema,
  legacySummaryCards,
  MAX_RECURRING_PER_PROJECT,
  type Message,
  type Notification,
  OPERATION_REUSED_MESSAGE,
  type Person,
  PLAN_LIMITS,
  type Plan,
  type PlanLimitKind,
  type Project,
  type RecurrenceRule,
  recurrenceRegistrationPlan,
  reminderTime,
  type Snapshot,
  type Status,
  type SummaryCard,
  TASK_SUMMARY_PAGE_SIZE,
  type Task,
  type TaskFields,
  type TaskSummaries,
  type TaskSummary,
  taskCreationSchema,
  taskFieldsSchema,
  tokyoDate,
  UNUSED_ATTACHMENT_RETENTION_MS,
} from "@taskroom/shared";
import { and, desc, sql as drizzleSql, inArray, ne } from "drizzle-orm";
import { readCategories } from "./categories";
import { completionNotice } from "./completion-notifications";
import type { Context, Env } from "./context";
import { queueCalendarProject } from "./google-calendar";
import { readGuides } from "./guides";
import {
  MESSAGE_DELETION_SQL,
  messageDeletionValues,
} from "./message-deletion";
import {
  planLimitError,
  planLimitSql,
  planLimitsEnabled,
  readPlan,
} from "./plan";
import {
  profilePersonColumns,
  profilePersonJoins,
  readProfile,
} from "./profile";
import {
  discardCopies,
  moveGuard,
  moveStatements,
  planAttachmentMove,
} from "./task-move";

export const taskColumns =
  "id, project_id AS projectId, title, description, status, priority, assignee_id AS assigneeId, start_date AS startDate, start_at AS startAt, due_date AS dueDate, due_at AS dueAt, version, source_message_id AS sourceMessageId, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt, recurring_task_id AS recurringTaskId, recurring_occurrence AS recurringOccurrence, category_ids AS categoryIds";
// A row read with taskColumns: the categories come as JSON text.
export type TaskRow = Omit<Task, "categoryIds"> & { categoryIds: string };
export function toTask(row: TaskRow): Task {
  return { ...row, categoryIds: JSON.parse(row.categoryIds) as string[] };
}
// What to save in category_ids. Evaluated with the write, so a category deleted
// meanwhile never comes back, and IDs of another project are dropped without a
// word. Their order means nothing: they are shown in the order of the project's
// categories. `ids` and `project` are SQL.
export const keptCategoriesSql = (ids: string, project: string) =>
  `(SELECT json_group_array(c.id) FROM task_categories c WHERE c.project_id=${project} AND c.id IN (SELECT value FROM json_each(${ids})))`;
// The categories of the same names in another project, for a task that goes
// there. Binds the person, who must be in the project the names come from, and
// the other project, then what `ids` binds.
const matchedCategoriesSql = (ids: string) =>
  `(SELECT json_group_array(DISTINCT d.id) FROM task_categories s JOIN project_members sm ON sm.project_id=s.project_id AND sm.user_id=? JOIN task_categories d ON d.name_key=s.name_key AND d.project_id=? WHERE s.id IN (SELECT value FROM json_each(${ids})))`;
export const activeAttachmentLinkSql = `(
  (l.target_type='message' AND EXISTS(SELECT 1 FROM messages m WHERE m.id=l.target_id AND m.created_at>? AND m.deleted_at IS NULL))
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
  ).first<TaskRow>();
  if (!task)
    throw new ORPCError("NOT_FOUND", { message: "タスクが見つかりません" });
  await member(ctx, task.projectId);
  return toTask(task);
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
// Before host_id existed, only project creation granted admin; invitations
// always granted member. Never infer a host from an ambiguous legacy record.
export const projectHostSql =
  "COALESCE(p.host_id,(SELECT CASE WHEN COUNT(*)=1 THEN MAX(host.user_id) END FROM project_members host WHERE host.project_id=p.id AND host.role='admin'))";
export function projectHostGuard(ctx: Context, projectId: string) {
  return {
    query: `EXISTS(SELECT 1 FROM projects p JOIN project_members m ON m.project_id=p.id WHERE p.id=? AND m.user_id=? AND ${projectHostSql}=?)`,
    values: [projectId, ctx.user.id, ctx.user.id] as unknown[],
  };
}
export async function projectHost(ctx: Context, projectId: string) {
  const guard = projectHostGuard(ctx, projectId);
  if (
    !(await sql(ctx, `SELECT 1 WHERE ${guard.query}`, ...guard.values).first())
  )
    throw new ORPCError("FORBIDDEN", {
      message: "この操作はプロジェクトのホストだけが実行できます",
    });
}
// Run with a task's creation: the draft it was made from is used up, whatever
// its version (a finished draft is always removed, even one added to on another
// device), and a draft already gone is no error. Only the person's own draft
// can be named.
function consumeDraftStatement(ctx: Context, draftId: string) {
  return sql(
    ctx,
    "DELETE FROM task_drafts WHERE id=? AND user_id=? RETURNING id AS consumedDraftId",
    draftId,
    ctx.user.id,
  );
}
// Whether a creation's batch really used up a draft, so it is worth telling
// the person's other apps about.
function usedUpDraft(results: D1Result[]) {
  return results.some((result) =>
    (result.results as Array<Record<string, unknown>> | undefined)?.some(
      (row) => row && "consumedDraftId" in row,
    ),
  );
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
/** Tells the open screens of `scope` to load again. */
export function publish(
  env: Pick<Env, "SYNC">,
  waitUntil: Context["waitUntil"],
  scope: string,
) {
  waitUntil(
    env.SYNC.get(env.SYNC.idFromName(scope))
      .fetch("https://sync.internal/publish", { method: "POST" })
      .then((response) => {
        if (!response.ok) throw new Error("SyncUnavailable");
      })
      .catch(() => {
        console.warn(
          JSON.stringify({
            event: "sync_delivery_failed",
            // Logs must not hold a user id.
            scope: scope.startsWith("user:") ? "user" : scope,
          }),
        );
      }),
  );
}
export function notify(ctx: Context, scope: string) {
  publish(ctx.env, (promise) => ctx.waitUntil(promise), scope);
}
export const OPERATION_REUSED = OPERATION_REUSED_MESSAGE;
export async function replayOperation<T>(
  ctx: Context,
  kind: string,
  input: { operationId: string },
  fingerprint?: string,
): Promise<T | null> {
  const previous = await sql(
    ctx,
    "SELECT user_id AS userId,kind,fingerprint,result FROM operations WHERE id=?",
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
    previous.fingerprint !==
      (fingerprint ?? (await digest(JSON.stringify(input))))
  )
    throw new ORPCError("CONFLICT", { message: OPERATION_REUSED });
  return JSON.parse(previous.result) as T;
}
// A plan limit is held by a condition in atomic's guard. This check runs the
// same condition first only to explain a refusal. It can fail because this very
// operation already succeeded, so a retry is let through to its stored result.
export async function explainPlanLimit(
  ctx: Context,
  operation: { kind: string; input: { operationId: string } },
  condition: { query: string; values: unknown[] },
  limit: {
    kind: PlanLimitKind;
    ownerId: string | null;
    message: (plan: Plan) => string;
  },
) {
  if (!planLimitsEnabled(ctx.env)) return;
  const row = await sql(
    ctx,
    `SELECT ${condition.query} AS allowed`,
    ...condition.values,
  ).first<{ allowed: number }>();
  if (row?.allowed) return;
  // Looked up after counting, so an identical request that committed in
  // between is still recognised.
  if (await replayOperation(ctx, operation.kind, operation.input)) return;
  const plan = await readPlan(ctx.env, limit.ownerId);
  throw planLimitError({
    kind: limit.kind,
    message: limit.message(plan),
    plan,
    owner: limit.ownerId === ctx.user.id,
  });
}
export async function atomic<T>(
  ctx: Context,
  kind: string,
  input: { operationId: string },
  guard: { query: string; values: unknown[] },
  result: T,
  statements: D1PreparedStatement[],
  checkAffectedAfterFirst = false,
  // Runs only when this call made the change, not when it replays one, with
  // the results of the statements it ran.
  committed?: (results: D1Result[]) => void,
): Promise<T> {
  const fingerprint = await digest(JSON.stringify(input));
  const replay = () => replayOperation<T>(ctx, kind, input, fingerprint);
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
  let results: D1Result[];
  try {
    results = await ctx.env.DB.batch([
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
  committed?.(results);
  return result;
}
export async function bootstrapWorkspace(ctx: Context) {
  const workspaceId = "workspace-main";
  if (
    !ctx.env.OWNER_EMAIL ||
    ctx.user.email.toLowerCase() !== ctx.env.OWNER_EMAIL.trim().toLowerCase()
  ) {
    // Everyone else joins the single shared workspace once the owner has created it.
    // A user who already belongs to a workspace needs no write on later snapshots.
    if (
      await sql(
        ctx,
        "SELECT 1 FROM workspace_members WHERE user_id=? LIMIT 1",
        ctx.user.id,
      ).first()
    )
      return;
    await sql(
      ctx,
      "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) SELECT id,? FROM workspaces WHERE id=?",
      ctx.user.id,
      workspaceId,
    ).run();
    return;
  }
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
export async function snapshot(
  ctx: Context,
  completedHistory = false,
  platform: "web" | "mobile" = "web",
  summaryCardsVersion?: 2,
): Promise<Snapshot> {
  await bootstrapWorkspace(ctx);
  // Started together and awaited together so a failure in one can never leave
  // another query rejecting unhandled.
  const [blocked, projects, workspace, guides, plan, categories] =
    await Promise.all([
      rows<{ userId: string }>(
        ctx,
        "SELECT blocked_id AS userId FROM user_blocks WHERE blocker_id=? ORDER BY created_at,blocked_id",
        ctx.user.id,
      ),
      rows<Project>(
        ctx,
        `SELECT p.id,p.workspace_id AS workspaceId,p.name,p.description,p.color,p.emoji,p.created_at AS createdAt,${projectHostSql} AS hostId,m.role,COALESCE(c.enabled,0) AS completionNotificationsEnabled FROM projects p JOIN project_members m ON m.project_id=p.id LEFT JOIN project_completion_preferences c ON c.project_id=p.id AND c.user_id=m.user_id WHERE m.user_id=? ORDER BY p.created_at`,
        ctx.user.id,
      ),
      sql(
        ctx,
        "SELECT w.id,w.name FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id WHERE m.user_id=? ORDER BY w.id LIMIT 1",
        ctx.user.id,
      ).first<{ id: string; name: string }>(),
      readGuides(ctx, platform),
      planLimitsEnabled(ctx.env) ? readPlan(ctx.env, ctx.user.id) : null,
      readCategories(ctx),
    ]);
  const layoutRecord = workspace
    ? await sql(
        ctx,
        `SELECT data,version FROM ${platform === "mobile" ? "mobile_page_layouts" : "page_layouts"} WHERE user_id=? AND workspace_id=?`,
        ctx.user.id,
        workspace.id,
      ).first<{ data: string; version: number }>()
    : null;
  const layout = layoutRecord
    ? layoutSchema.parse(JSON.parse(layoutRecord.data))
    : structuredClone(DEFAULT_LAYOUT);
  const allowed = new Set(projects.map((p) => p.id));
  if (summaryCardsVersion !== 2)
    layout.summaryCards = legacySummaryCards(layout.summaryCards);
  layout.views = layout.views.map((view) => ({
    ...view,
    projectId:
      view.projectId && !allowed.has(view.projectId) ? null : view.projectId,
    ...(view.projectIds
      ? { projectIds: view.projectIds.filter((id) => allowed.has(id)) }
      : {}),
  }));
  const base: Snapshot = {
    user: ctx.user,
    profile: await readProfile(ctx),
    workspace,
    projects: projects.map((project) => ({
      ...project,
      completionNotificationsEnabled: Boolean(
        project.completionNotificationsEnabled,
      ),
    })),
    categories,
    people: [],
    friendUserIds: [],
    blockedUserIds: blocked.map((row) => row.userId),
    tasks: [],
    messages: [],
    attachments: [],
    notifications: [],
    layout,
    layoutVersion: layoutRecord?.version ?? 0,
    serverTime: new Date().toISOString(),
    local: ctx.local,
    truncated: false,
    completedTasksTruncated: false,
    chatStates: {},
    taskSummaries: {
      all: emptyTaskSummary(),
      mine: emptyTaskSummary(),
      projects: {},
    },
    ...(guides ? { guides } : {}),
    ...(plan ? { plan } : {}),
  };
  if (!projects.length) return base;
  // Keep the number of D1 parameters fixed even for more than 100 projects.
  const projectIds = JSON.stringify(projects.map((p) => p.id)),
    projectScope = "SELECT value FROM json_each(?)";
  const [
    tasks,
    recentCompleted,
    taskSummaries,
    chatStates,
    people,
    messages,
    attachments,
    notifications,
    ownedFriends,
  ] = await Promise.all([
    ctx.db
      .select()
      .from(taskTable)
      .where(
        and(
          inArray(
            taskTable.projectId,
            drizzleSql`(SELECT value FROM json_each(${projectIds}))`,
          ),
          completedHistory ? ne(taskTable.status, "done") : undefined,
        ),
      )
      .orderBy(desc(taskTable.updatedAt), desc(taskTable.id))
      .limit(2001),
    completedHistory
      ? rows<TaskRow>(
          ctx,
          `SELECT ${taskColumns} FROM tasks WHERE project_id IN (${projectScope}) AND status='done' ORDER BY ${taskCompletionSql} DESC,id DESC LIMIT ${COMPLETED_HISTORY_PAGE_SIZE + 1}`,
          projectIds,
        )
      : Promise.resolve([] as TaskRow[]),
    readTaskSummaries(ctx, new Date(base.serverTime)),
    readChatStates(ctx),
    rows<Person & { projectId: string; role: string }>(
      ctx,
      `SELECT ${profilePersonColumns},m.project_id AS projectId,m.role FROM user u JOIN project_members m ON u.id=m.user_id ${profilePersonJoins} WHERE m.project_id IN (${projectScope})`,
      projectIds,
    ),
    rows<Omit<Message, "mentions"> & { mentions: string }>(
      ctx,
      `SELECT m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,m.mentions,m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.deleted_at AS deletedAt,t.id AS taskId,mp.sequence FROM messages m JOIN message_positions mp ON mp.message_id=m.id LEFT JOIN tasks t ON t.source_message_id=m.id WHERE m.project_id IN (${projectScope}) ORDER BY m.created_at DESC,m.id DESC LIMIT 201`,
      projectIds,
    ),
    rows<Attachment>(
      ctx,
      `SELECT a.id,a.project_id AS projectId,a.name,a.mime,a.size,a.created_at AS createdAt,l.target_type AS targetType,l.target_id AS targetId FROM attachments a JOIN attachment_links l ON l.attachment_id=a.id WHERE a.project_id IN (${projectScope}) AND a.ready=1 AND ${activeAttachmentLinkSql}`,
      projectIds,
      attachmentCutoff(),
      attachmentCutoff(),
    ),
    rows<Notification>(
      ctx,
      `SELECT id,project_id AS projectId,kind,task_id AS taskId,message_id AS messageId,title,read_at AS readAt,created_at AS createdAt FROM notifications WHERE user_id=? AND project_id IN (${projectScope}) ORDER BY created_at DESC LIMIT 100`,
      ctx.user.id,
      projectIds,
    ),
    rows<{ userId: string }>(
      ctx,
      "SELECT contact_user_id AS userId FROM friends WHERE user_id=? AND contact_user_id IS NOT NULL",
      ctx.user.id,
    ),
  ]);
  const ownedFriendIds = new Set(ownedFriends.map((friend) => friend.userId));
  return {
    ...base,
    tasks: [
      ...tasks.slice(0, 2000),
      ...recentCompleted.slice(0, COMPLETED_HISTORY_PAGE_SIZE).map(toTask),
    ],
    taskSummaries,
    chatStates,
    completedTasksTruncated:
      recentCompleted.length > COMPLETED_HISTORY_PAGE_SIZE,
    people,
    friendUserIds: [
      ...new Set(
        people
          .filter((person) => ownedFriendIds.has(person.id))
          .map((person) => person.id),
      ),
    ],
    messages: messages
      .slice(0, 200)
      .reverse()
      .map((m) => ({ ...m, mentions: JSON.parse(m.mentions) as string[] })),
    attachments,
    notifications,
    truncated: tasks.length > 2000 || messages.length > 200,
  };
}

function emptyTaskSummary(): TaskSummary {
  return {
    all: 0,
    today: 0,
    upcoming: 0,
    overdue: 0,
    completed: 0,
    todo: 0,
    in_progress: 0,
    progress: 0,
  };
}

export async function readChatStates(ctx: Context, projectId?: string) {
  const states = await rows<ChatReadState & { projectId: string }>(
    ctx,
    `SELECT pm.project_id AS projectId, COALESCE(r.last_read_sequence,0) AS lastReadSequence,
      COALESCE(MAX(mp.sequence),0) AS latestSequence,
      SUM(CASE WHEN mp.sequence>COALESCE(r.last_read_sequence,0) AND m.author_id!=pm.user_id AND m.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=pm.user_id AND b.blocked_id=m.author_id) THEN 1 ELSE 0 END) AS unread
    FROM project_members pm
    LEFT JOIN chat_read_states r ON r.project_id=pm.project_id AND r.user_id=pm.user_id
    LEFT JOIN messages m ON m.project_id=pm.project_id
    LEFT JOIN message_positions mp ON mp.message_id=m.id
    WHERE pm.user_id=? ${projectId ? "AND pm.project_id=?" : ""}
    GROUP BY pm.project_id`,
    ctx.user.id,
    ...(projectId ? [projectId] : []),
  );
  return Object.fromEntries(
    states.map(({ projectId: id, ...state }) => [id, state]),
  );
}

export async function readChat(
  ctx: Context,
  input: { projectId: string; throughId: string },
): Promise<ChatReadState> {
  await member(ctx, input.projectId);
  const observed = await sql(
    ctx,
    "SELECT mp.sequence FROM message_positions mp JOIN messages m ON m.id=mp.message_id WHERE m.id=? AND m.project_id=?",
    input.throughId,
    input.projectId,
  ).first<{ sequence: number }>();
  if (!observed) throw new ORPCError("NOT_FOUND");
  // A client acknowledges a displayed message, never the request's arrival time.
  // Concurrent newer posts stay unread; older requests cannot move the cursor back.
  const result = await sql(
    ctx,
    `INSERT INTO chat_read_states(user_id,project_id,last_read_sequence,updated_at)
    SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)
    ON CONFLICT(user_id,project_id) DO UPDATE SET last_read_sequence=excluded.last_read_sequence,updated_at=excluded.updated_at
    WHERE excluded.last_read_sequence>chat_read_states.last_read_sequence`,
    ctx.user.id,
    input.projectId,
    observed.sequence,
    new Date().toISOString(),
    input.projectId,
    ctx.user.id,
  ).run();
  const state = (await readChatStates(ctx, input.projectId))[input.projectId];
  if (!state) throw new ORPCError("FORBIDDEN");
  if (result.meta.changes) notify(ctx, `user:${ctx.user.id}`);
  return state;
}

function summaryConditions(now: Date) {
  const today = tokyoDate(now);
  const thirdDay = tokyoDate(new Date(now.getTime() + 3 * 86400000));
  const dueDate = "COALESCE(due_date,date(due_at,'+9 hours'))";
  return {
    all: { text: "1=1", values: [] },
    progress: { text: "1=1", values: [] },
    completed: { text: "status='done'", values: [] },
    todo: { text: "status='todo'", values: [] },
    in_progress: { text: "status='in_progress'", values: [] },
    today: {
      text: `status!='done' AND ${dueDate}=?`,
      values: [today],
    },
    upcoming: {
      text: `status!='done' AND ${dueDate}>? AND ${dueDate}<=?`,
      values: [today, thirdDay],
    },
    overdue: {
      text: "status!='done' AND ((due_at IS NOT NULL AND julianday(due_at)<julianday(?)) OR (due_at IS NULL AND due_date<?))",
      values: [now.toISOString(), today],
    },
  } satisfies Record<SummaryCard, { text: string; values: string[] }>;
}

export async function readTaskSummaries(
  ctx: Context,
  now = new Date(),
  projectId?: string,
): Promise<TaskSummaries> {
  if (projectId) await member(ctx, projectId);
  const conditions = summaryConditions(now);
  const grouped = await rows<TaskSummary & { projectId: string; own: number }>(
    ctx,
    `SELECT project_id AS projectId, assignee_id=? AS own, COUNT(*) AS 'all',
      SUM(${conditions.completed.text}) AS completed,
      SUM(${conditions.todo.text}) AS todo,
      SUM(${conditions.in_progress.text}) AS in_progress,
      SUM(${conditions.today.text}) AS today,
      SUM(${conditions.upcoming.text}) AS upcoming,
      SUM(${conditions.overdue.text}) AS overdue
    FROM tasks WHERE project_id IN (SELECT project_id FROM project_members WHERE user_id=?)
      ${projectId ? "AND project_id=?" : ""}
    GROUP BY project_id,assignee_id=?`,
    ctx.user.id,
    ...conditions.today.values,
    ...conditions.upcoming.values,
    ...conditions.overdue.values,
    ctx.user.id,
    ...(projectId ? [projectId] : []),
    ctx.user.id,
  );
  const result: TaskSummaries = {
    all: emptyTaskSummary(),
    mine: emptyTaskSummary(),
    projects: {},
  };
  function add(target: TaskSummary, part: TaskSummary) {
    for (const key of [
      "all",
      "today",
      "upcoming",
      "overdue",
      "completed",
      "todo",
      "in_progress",
    ] as const)
      target[key] += part[key] ?? 0;
    target.progress = target.all
      ? Math.round((target.completed / target.all) * 100)
      : 0;
  }
  for (const row of grouped) {
    result.projects[row.projectId] ??= {
      all: emptyTaskSummary(),
      mine: emptyTaskSummary(),
    };
    const project = result.projects[row.projectId];
    add(result.all, row);
    add(project.all, row);
    if (row.own === 1) {
      add(result.mine, row);
      add(project.mine, row);
    }
  }
  return result;
}

export async function taskSummaryDetails(
  ctx: Context,
  input: {
    projectId?: string;
    mine: boolean;
    card: SummaryCard;
    at?: string;
    cursor?: { updatedAt: string; id: string };
  },
) {
  if (input.projectId) await member(ctx, input.projectId);
  const category = summaryConditions(
    input.at ? new Date(input.at) : new Date(),
  )[input.card];
  const conditions = [
    "project_id IN (SELECT project_id FROM project_members WHERE user_id=?)",
    `(${category.text})`,
  ];
  const values: unknown[] = [ctx.user.id, ...category.values];
  if (input.projectId) {
    conditions.push("project_id=?");
    values.push(input.projectId);
  }
  if (input.mine) {
    conditions.push("assignee_id=?");
    values.push(ctx.user.id);
  }
  const countStatement = sql(
    ctx,
    `SELECT COUNT(*) AS total,SUM(status='todo') AS todo,SUM(status='in_progress') AS in_progress,SUM(status='done') AS done FROM tasks WHERE ${conditions.join(" AND ")}`,
    ...values,
  );
  if (input.cursor) {
    conditions.push("(updated_at<? OR (updated_at=? AND id<?))");
    const cursorTime = new Date(input.cursor.updatedAt).toISOString();
    values.push(cursorTime, cursorTime, input.cursor.id);
  }
  // Read the total and page together so concurrent writes cannot split them.
  const [counts, page] = await ctx.env.DB.batch([
    countStatement,
    sql(
      ctx,
      `SELECT ${taskColumns} FROM tasks WHERE ${conditions.join(" AND ")} ORDER BY updated_at DESC,id DESC LIMIT ${TASK_SUMMARY_PAGE_SIZE + 1}`,
      ...values,
    ),
  ]);
  const count = counts.results[0] as Record<Status | "total", number | null>;
  const records = page.results as unknown as TaskRow[];
  const tasks = records.slice(0, TASK_SUMMARY_PAGE_SIZE).map(toTask);
  const last = tasks.at(-1);
  return {
    total: count.total ?? 0,
    statusCounts: {
      todo: count.todo ?? 0,
      in_progress: count.in_progress ?? 0,
      done: count.done ?? 0,
    },
    tasks,
    nextCursor:
      records.length > TASK_SUMMARY_PAGE_SIZE && last
        ? { updatedAt: last.updatedAt, id: last.id }
        : null,
  };
}

export async function completedTaskHistory(
  ctx: Context,
  input: {
    projectId?: string;
    mine: boolean;
    query?: string;
    cursor?: { completedAt: string; id: string };
  },
) {
  if (input.projectId) await member(ctx, input.projectId);
  const conditions = [
    "status='done'",
    "project_id IN (SELECT project_id FROM project_members WHERE user_id=?)",
  ];
  const values: unknown[] = [ctx.user.id];
  if (input.projectId) {
    conditions.push("project_id=?");
    values.push(input.projectId);
  }
  if (input.mine) {
    conditions.push("assignee_id=?");
    values.push(ctx.user.id);
  }
  if (input.query) {
    conditions.push("instr(lower(title||' '||description),lower(?))>0");
    values.push(input.query);
  }
  if (input.cursor) {
    const cursorTime = new Date(input.cursor.completedAt).toISOString();
    conditions.push(
      `(${taskCompletionSql}<? OR (${taskCompletionSql}=? AND id<?))`,
    );
    values.push(cursorTime, cursorTime, input.cursor.id);
  }
  const records = await rows<TaskRow>(
    ctx,
    `SELECT ${taskColumns} FROM tasks WHERE ${conditions.join(" AND ")} ORDER BY ${taskCompletionSql} DESC,id DESC LIMIT ${COMPLETED_HISTORY_PAGE_SIZE + 1}`,
    ...values,
  );
  const tasks = records.slice(0, COMPLETED_HISTORY_PAGE_SIZE).map(toTask);
  const last = tasks.at(-1);
  return {
    tasks,
    nextCursor:
      records.length > COMPLETED_HISTORY_PAGE_SIZE && last
        ? { completedAt: last.completedAt ?? last.updatedAt, id: last.id }
        : null,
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
      "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at,actor_id) SELECT ?,?,?,'assignment',?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=?)",
      crypto.randomUUID(),
      task.assigneeId,
      task.projectId,
      task.id,
      task.title,
      `assignment:${operationId}`,
      task.updatedAt,
      ctx.user.id,
      task.assigneeId,
      ctx.user.id,
    ),
  ];
}
function recurringRegistrationStatements(
  ctx: Context,
  recurringId: string,
  plan: NonNullable<ReturnType<typeof recurrenceRegistrationPlan>>,
  now: string,
): D1PreparedStatement[] {
  if (!plan.due.length) return [];
  const occurrences = JSON.stringify(
    plan.due.map((dates) => ({
      ...dates,
      id: `repeat-${recurringId}-${dates.occurrence}`,
      notificationId: crypto.randomUUID(),
      remindAt: reminderTime(dates),
    })),
  );
  // Bind the date rows as JSON so even a daily rule with a 365-day lead uses
  // only two statements, rather than exceeding D1 query/parameter limits.
  return [
    sql(
      ctx,
      `INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,start_date,start_at,due_date,due_at,remind_at,version,source_message_id,created_at,updated_at,completed_at,recurring_task_id,recurring_occurrence,category_ids)
       SELECT json_extract(o.value,'$.id'),r.project_id,json_extract(r.template_json,'$.title'),json_extract(r.template_json,'$.description'),'todo',json_extract(r.template_json,'$.priority'),json_extract(r.template_json,'$.assigneeId'),json_extract(o.value,'$.startDate'),json_extract(o.value,'$.startAt'),json_extract(o.value,'$.dueDate'),json_extract(o.value,'$.dueAt'),json_extract(o.value,'$.remindAt'),1,NULL,?,?,NULL,r.id,json_extract(o.value,'$.occurrence'),${keptCategoriesSql("json_extract(r.template_json,'$.categoryIds')", "r.project_id")}
       FROM recurring_tasks r JOIN json_each(?) o WHERE r.id=?`,
      now,
      now,
      occurrences,
      recurringId,
    ),
    sql(
      ctx,
      `INSERT INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at,actor_id)
       SELECT json_extract(o.value,'$.notificationId'),t.assignee_id,t.project_id,'assignment',t.id,t.title,'recurring:'||t.recurring_task_id||':'||t.recurring_occurrence,?,?
       FROM json_each(?) o JOIN tasks t ON t.id=json_extract(o.value,'$.id')
       WHERE t.recurring_task_id=? AND t.assignee_id IS NOT NULL AND t.assignee_id!=?
       AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=t.assignee_id AND b.blocked_id=?)`,
      now,
      ctx.user.id,
      occurrences,
      recurringId,
      ctx.user.id,
      ctx.user.id,
    ),
  ];
}
export async function createTask(
  ctx: Context,
  input: TaskFields & {
    projectId: string;
    operationId: string;
    sourceMessageId?: string;
    sourceNoteId?: string;
    sourceNoteVersion?: number;
    recurrence?: RecurrenceRule | null;
    completionNotificationsEnabled?: boolean;
    draftId?: string;
  },
) {
  if (input.recurrence && !taskCreationSchema.safeParse(input).success)
    throw new ORPCError("BAD_REQUEST", {
      message: "定期タスクの期限と繰り返し設定を確認してください",
    });
  if (input.sourceNoteId) {
    const note = await sql(
      ctx,
      "SELECT task_id AS taskId FROM personal_notes WHERE id=? AND user_id=?",
      input.sourceNoteId,
      ctx.user.id,
    ).first<{ taskId: string | null }>();
    if (!note)
      throw new ORPCError("NOT_FOUND", { message: "メモが見つかりません" });
    if (note.taskId) {
      const existing = await taskForUser(ctx, note.taskId);
      if (existing.projectId !== input.projectId)
        throw new ORPCError("CONFLICT", {
          message: "このメモはすでに別のプロジェクトのタスクに変換されています",
        });
      const guard = projectGuard(ctx, input.projectId);
      guard.query +=
        " AND EXISTS(SELECT 1 FROM personal_notes WHERE id=? AND user_id=? AND task_id=?)";
      guard.values.push(input.sourceNoteId, ctx.user.id, existing.id);
      return atomic(
        ctx,
        "note.convert",
        input,
        guard,
        { id: existing.id, reused: true },
        // Not reached with a draft today (memos are converted without one),
        // but a draft named here is used up like on any creation.
        input.draftId ? [consumeDraftStatement(ctx, input.draftId)] : [],
        false,
        (results) => {
          if (usedUpDraft(results)) notify(ctx, `user:${ctx.user.id}`);
        },
      );
    }
  }
  await member(ctx, input.projectId);
  await validateAssignee(ctx, input.projectId, input.assigneeId);
  function reuseMessageTask(taskId: string) {
    const guard = projectGuard(ctx, input.projectId);
    guard.query +=
      " AND EXISTS(SELECT 1 FROM tasks WHERE id=? AND project_id=? AND source_message_id=?)";
    guard.values.push(taskId, input.projectId, input.sourceMessageId);
    // A reused conversion is also a successful operation. Keep its receipt so
    // a lost response can be replayed after the source is deleted. The draft
    // it was finished from is used up all the same.
    return atomic(
      ctx,
      "task.create",
      input,
      guard,
      { id: taskId, reused: true },
      input.draftId ? [consumeDraftStatement(ctx, input.draftId)] : [],
      false,
      (results) => {
        if (usedUpDraft(results)) notify(ctx, `user:${ctx.user.id}`);
      },
    );
  }
  let attachmentIds = input.attachmentIds;
  if (input.sourceMessageId) {
    // A successful conversion survives deletion of its source, including a
    // retry after the original response was lost. Membership was checked above.
    const previous = await replayOperation<{ id: string; reused: boolean }>(
      ctx,
      "task.create",
      input,
    );
    if (previous) return previous;
    const message = await sql(
      ctx,
      "SELECT id FROM messages WHERE id=? AND project_id=? AND deleted_at IS NULL",
      input.sourceMessageId,
      input.projectId,
    ).first();
    if (!message)
      throw new ORPCError("NOT_FOUND", { message: "元の投稿が見つかりません" });
    const existing = await sql(
      ctx,
      "SELECT id FROM tasks WHERE source_message_id=? AND project_id=?",
      input.sourceMessageId,
      input.projectId,
    ).first<{ id: string }>();
    if (existing) return reuseMessageTask(existing.id);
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
  const recurrenceId = input.recurrence ? crypto.randomUUID() : null;
  const recurrencePlan = input.recurrence
    ? recurrenceRegistrationPlan(
        input,
        input.recurrence,
        tokyoDate(new Date(now)),
      )
    : null;
  if (input.recurrence && !recurrencePlan)
    throw new ORPCError("BAD_REQUEST", {
      message: "次回の期限を計算できません。期限と繰り返しを確認してください",
    });
  const task: Task = {
    ...input,
    startDate: input.startDate ?? null,
    startAt: input.startAt ?? null,
    id: crypto.randomUUID(),
    version: 1,
    sourceMessageId: input.sourceMessageId ?? null,
    createdAt: now,
    updatedAt: now,
    completedAt: input.status === "done" ? now : null,
    recurringTaskId: recurrenceId,
    recurringOccurrence: recurrenceId ? 0 : null,
  };
  // An older client finishing a draft does not know of the draft's categories.
  const categories = input.categoryIds
    ? {
        query: keptCategoriesSql("?", "?"),
        values: [input.projectId, JSON.stringify(input.categoryIds)],
      }
    : input.draftId
      ? {
          query: matchedCategoriesSql(
            "(SELECT json_extract(data,'$.categoryIds') FROM task_drafts WHERE id=? AND user_id=?)",
          ),
          values: [ctx.user.id, input.projectId, input.draftId, ctx.user.id],
        }
      : null;
  const guard = writeGuard(
    ctx,
    input.projectId,
    attachmentIds,
    input.assigneeId ? [input.assigneeId] : [],
  );
  if (input.sourceMessageId) {
    guard.query +=
      " AND EXISTS(SELECT 1 FROM messages WHERE id=? AND project_id=? AND deleted_at IS NULL)";
    guard.values.push(input.sourceMessageId, input.projectId);
  }
  if (input.sourceNoteId) {
    guard.query +=
      " AND EXISTS(SELECT 1 FROM personal_notes WHERE id=? AND user_id=? AND version=? AND task_id IS NULL)";
    guard.values.push(input.sourceNoteId, ctx.user.id, input.sourceNoteVersion);
  }
  if (recurrenceId) {
    guard.query +=
      " AND (SELECT COUNT(*) FROM recurring_tasks WHERE project_id=?)<?";
    guard.values.push(input.projectId, MAX_RECURRING_PER_PROJECT);
    const count = await sql(
      ctx,
      "SELECT COUNT(*) AS count FROM recurring_tasks WHERE project_id=? AND NOT EXISTS(SELECT 1 FROM operations WHERE id=? AND user_id=?)",
      input.projectId,
      input.operationId,
      ctx.user.id,
    ).first<{ count: number }>();
    if ((count?.count ?? 0) >= MAX_RECURRING_PER_PROJECT)
      throw new ORPCError("BAD_REQUEST", {
        message: `定期タスクは1プロジェクトにつき${MAX_RECURRING_PER_PROJECT}件までです`,
      });
    if (planLimitsEnabled(ctx.env)) {
      // The host's series across all their projects, stopped ones included. A
      // project with no host counts only its own, against the free limit.
      const hostOfProject = "(SELECT host_id FROM projects WHERE id=?)";
      const room = {
        query: `(SELECT COUNT(*) FROM recurring_tasks r JOIN projects p ON p.id=r.project_id WHERE p.id=? OR p.host_id=${hostOfProject}) < ${planLimitSql(ctx.env, "recurring", hostOfProject)}`,
        values: [input.projectId, input.projectId, input.projectId],
      };
      const project = await sql(
        ctx,
        "SELECT host_id AS hostId FROM projects WHERE id=?",
        input.projectId,
      ).first<{ hostId: string | null }>();
      await explainPlanLimit(
        ctx,
        { kind: input.sourceNoteId ? "note.convert" : "task.create", input },
        room,
        {
          kind: "recurring",
          ownerId: project?.hostId ?? null,
          message: () =>
            `定期タスクは${PLAN_LIMITS.free.recurring}件までです（ホストのプロジェクトの合計）`,
        },
      );
      guard.query += ` AND ${room.query}`;
      guard.values.push(...room.values);
    }
  }
  try {
    const result = await atomic(
      ctx,
      input.sourceNoteId ? "note.convert" : "task.create",
      input,
      guard,
      { id: task.id, reused: false },
      [
        ...(recurrenceId && input.recurrence && recurrencePlan
          ? [
              sql(
                ctx,
                `INSERT INTO recurring_tasks(id,project_id,creator_id,template_json,unit,interval,advance_days,active,next_occurrence,next_add_date,version,created_at,updated_at) VALUES(?,?,?,${categories ? `json_set(?,'$.categoryIds',json(${categories.query}))` : "?"},?,?,?,?,?,?,1,?,?)`,
                recurrenceId,
                input.projectId,
                ctx.user.id,
                JSON.stringify(
                  taskFieldsSchema.parse({
                    ...input,
                    status: "todo",
                    attachmentIds: [],
                  }),
                ),
                ...(categories?.values ?? []),
                input.recurrence.unit,
                input.recurrence.interval,
                input.recurrence.advanceDays,
                recurrencePlan.nextDates ? 1 : 0,
                recurrencePlan.nextOccurrence,
                recurrencePlan.nextDates?.addDate ?? null,
                now,
                now,
              ),
            ]
          : []),
        sql(
          ctx,
          `INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,start_date,start_at,due_date,due_at,remind_at,version,source_message_id,created_at,updated_at,completed_at,recurring_task_id,recurring_occurrence,category_ids) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,${categories?.query ?? "'[]'"})`,
          task.id,
          task.projectId,
          task.title,
          task.description,
          task.status,
          task.priority,
          task.assigneeId,
          task.startDate,
          task.startAt,
          task.dueDate,
          task.dueAt,
          reminderTime(task),
          task.sourceMessageId,
          now,
          now,
          task.completedAt,
          recurrenceId,
          recurrenceId ? 0 : null,
          ...(categories?.values ?? []),
        ),
        ...(input.completionNotificationsEnabled === undefined
          ? []
          : [
              sql(
                ctx,
                "INSERT INTO task_completion_preferences(user_id,task_id,project_id,enabled,version,updated_at) VALUES(?,?,?,?,1,?)",
                ctx.user.id,
                task.id,
                task.projectId,
                input.completionNotificationsEnabled ? 1 : 0,
                now,
              ),
            ]),
        ...(recurrenceId && recurrencePlan
          ? recurringRegistrationStatements(
              ctx,
              recurrenceId,
              recurrencePlan,
              now,
            )
          : []),
        ...attachmentStatements(ctx, "task", task.id, attachmentIds),
        ...assignment(ctx, task, input.operationId),
        ...(input.draftId ? [consumeDraftStatement(ctx, input.draftId)] : []),
        ...(input.sourceNoteId
          ? [
              sql(
                ctx,
                "UPDATE personal_notes SET task_id=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND task_id IS NULL",
                task.id,
                now,
                input.sourceNoteId,
                ctx.user.id,
                input.sourceNoteVersion,
              ),
            ]
          : []),
      ],
      false,
      // Converting a memo changes the memo (it moves to the top of the memo
      // widget); finishing a draft removes it. Both are this person's own
      // lists, told only when this call changed them.
      (results) => {
        const changesOwnData = Boolean(
          input.sourceNoteId || usedUpDraft(results),
        );
        if (changesOwnData) notify(ctx, `user:${ctx.user.id}`);
      },
    );
    notify(ctx, input.projectId);
    queueCalendarProject(ctx, input.projectId);
    return result;
  } catch (error) {
    if (input.sourceNoteId) {
      const existing = await sql(
        ctx,
        "SELECT t.id FROM personal_notes n JOIN tasks t ON t.id=n.task_id WHERE n.id=? AND n.user_id=? AND t.project_id=?",
        input.sourceNoteId,
        ctx.user.id,
        input.projectId,
      ).first<{ id: string }>();
      if (existing) {
        await member(ctx, input.projectId);
        const guard = projectGuard(ctx, input.projectId);
        guard.query +=
          " AND EXISTS(SELECT 1 FROM personal_notes WHERE id=? AND user_id=? AND task_id=?)";
        guard.values.push(input.sourceNoteId, ctx.user.id, existing.id);
        return atomic(
          ctx,
          "note.convert",
          input,
          guard,
          { id: existing.id, reused: true },
          input.draftId ? [consumeDraftStatement(ctx, input.draftId)] : [],
          false,
          (results) => {
            if (usedUpDraft(results)) notify(ctx, `user:${ctx.user.id}`);
          },
        );
      }
    }
    if (input.sourceMessageId) {
      const existing = await sql(
        ctx,
        "SELECT id FROM tasks WHERE source_message_id=? AND project_id=?",
        input.sourceMessageId,
        input.projectId,
      ).first<{ id: string }>();
      if (existing) return reuseMessageTask(existing.id);
    }
    throw error;
  }
}
export async function updateTask(
  ctx: Context,
  input: TaskFields & {
    id: string;
    version: number;
    operationId: string;
    // Set to move the task to another project the user is also in.
    projectId?: string;
  },
) {
  const previous = await taskForUser(ctx, input.id);
  // A move that already committed (its response lost) is replayed before any
  // check: the task and its copied attachments are in the new project now.
  if (input.projectId) {
    const prior = await replayOperation<{ id: string; version: number }>(
      ctx,
      "task.update",
      input,
    );
    if (prior) return prior;
  }
  const projectId = input.projectId ?? previous.projectId;
  const moving = projectId !== previous.projectId;
  if (moving) {
    await member(ctx, projectId);
    // An edit based on an older version would fail at the write anyway; say so
    // before copying any file to the new project.
    if (previous.version !== input.version)
      throw new ORPCError("CONFLICT", {
        message:
          "別の端末で更新されたか、アクセス権が変更されました。最新の内容を確認してください。",
      });
  }
  const startDate =
    input.startDate === undefined
      ? (previous.startDate ?? null)
      : input.startDate;
  const startAt =
    input.startAt === undefined ? (previous.startAt ?? null) : input.startAt;
  const period = taskFieldsSchema.safeParse({ ...input, startDate, startAt });
  if (!period.success)
    throw new ORPCError("BAD_REQUEST", {
      message:
        period.error.issues[0]?.message ?? "開始と期限を確認してください",
    });
  await validateAssignee(ctx, projectId, input.assigneeId);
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
  // Attachments go with the task: moved, or copied when also used elsewhere.
  const plan = moving
    ? await planAttachmentMove(
        ctx,
        input.id,
        previous.projectId,
        projectId,
        input.attachmentIds,
      )
    : null;
  const attachmentIds = plan?.ids ?? input.attachmentIds;
  const updated = {
    ...previous,
    ...input,
    projectId,
    ...(moving
      ? {
          sourceMessageId: null,
          recurringTaskId: null,
          recurringOccurrence: null,
        }
      : {}),
    startDate,
    startAt,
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
  const guard = writeGuard(
    ctx,
    previous.projectId,
    input.attachmentIds,
    !moving && input.assigneeId ? [input.assigneeId] : [],
  );
  if (moving && plan) {
    // Also a member of the new project, and so is the person assigned.
    const extra = moveGuard(
      ctx.env,
      input.id,
      previous.projectId,
      projectId,
      plan,
    );
    guard.query += ` AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)${
      input.assigneeId
        ? " AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)"
        : ""
    }${extra.query}`;
    guard.values.push(
      projectId,
      ctx.user.id,
      ...(input.assigneeId ? [projectId, input.assigneeId] : []),
      ...extra.values,
    );
  }
  // Left out by an older client: the same categories, or in another project
  // the ones of the same names.
  const categories = input.categoryIds
    ? {
        query: `,category_ids=${keptCategoriesSql("?", "?")}`,
        values: [projectId, JSON.stringify(input.categoryIds)],
      }
    : moving
      ? {
          query: `,category_ids=${matchedCategoriesSql("tasks.category_ids")}`,
          values: [ctx.user.id, projectId],
        }
      : { query: "", values: [] };
  const result = await atomic(
    ctx,
    "task.update",
    input,
    guard,
    { id: input.id, version: updated.version },
    [
      // A task leaves its chat post and its recurring series behind: both
      // belong to the old project.
      sql(
        ctx,
        `UPDATE tasks SET project_id=?,source_message_id=CASE WHEN project_id=? THEN source_message_id END,recurring_task_id=CASE WHEN project_id=? THEN recurring_task_id END,recurring_occurrence=CASE WHEN project_id=? THEN recurring_occurrence END,title=?,description=?,status=?,priority=?,assignee_id=?,start_date=?,start_at=?,due_date=?,due_at=?,remind_at=?,version=version+1,updated_at=?,completed_at=?${categories.query} WHERE id=? AND version=?`,
        projectId,
        projectId,
        projectId,
        projectId,
        input.title,
        input.description,
        input.status,
        input.priority,
        input.assigneeId,
        startDate,
        startAt,
        input.dueDate,
        input.dueAt,
        reminderTime(input),
        updated.updatedAt,
        completedAt,
        ...categories.values,
        input.id,
        input.version,
      ),
      ...(moving && plan
        ? moveStatements(ctx, input.id, previous.projectId, projectId, plan)
        : []),
      sql(
        ctx,
        "DELETE FROM attachment_links WHERE target_type='task' AND target_id=?",
        input.id,
      ),
      ...attachmentStatements(ctx, "task", input.id, attachmentIds),
      ...(previous.assigneeId !== input.assigneeId
        ? assignment(ctx, updated, input.operationId)
        : []),
      ...(previous.status !== "done" && input.status === "done"
        ? [completionNotice(ctx, updated, input.operationId, updated.updatedAt)]
        : []),
    ],
    true,
  ).catch(async (error: unknown) => {
    if (plan) await discardCopies(ctx, plan);
    throw error;
  });
  // The same operation may have committed first from another request; its
  // own copies are linked and ready, so only this request's spares remain.
  if (plan?.copies.length) await discardCopies(ctx, plan);
  if (moving) {
    notify(ctx, projectId);
    queueCalendarProject(ctx, projectId);
  }
  notify(ctx, previous.projectId);
  queueCalendarProject(ctx, previous.projectId);
  return result;
}
export async function setTaskStatus(
  ctx: Context,
  input: { id: string; version: number; status: Status; operationId: string },
  // What a repeated request is recognized by, when it is not `input` itself.
  operation: { kind: string; input: { operationId: string } } = {
    kind: "task.status",
    input,
  },
) {
  const task = await taskForUser(ctx, input.id);
  const now = new Date().toISOString();
  const result = await atomic(
    ctx,
    operation.kind,
    operation.input,
    projectGuard(ctx, task.projectId),
    { id: input.id, version: input.version + 1 },
    [
      sql(
        ctx,
        "UPDATE tasks SET completed_at=CASE WHEN ?='done' THEN CASE WHEN status='done' THEN COALESCE(completed_at,updated_at) ELSE ? END ELSE NULL END,status=?,version=version+1,updated_at=? WHERE id=? AND version=?",
        input.status,
        now,
        input.status,
        now,
        input.id,
        input.version,
      ),
      ...(task.status !== "done" && input.status === "done"
        ? [completionNotice(ctx, task, input.operationId, now)]
        : []),
    ],
    true,
  );
  notify(ctx, task.projectId);
  queueCalendarProject(ctx, task.projectId);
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
  queueCalendarProject(ctx, task.projectId);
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
    rootMessageId?: string;
  },
) {
  await member(ctx, input.projectId);
  if (input.rootMessageId) {
    const root = await sql(
      ctx,
      "SELECT id FROM messages WHERE id=? AND project_id=? AND NOT EXISTS(SELECT 1 FROM message_replies WHERE message_id=messages.id)",
      input.rootMessageId,
      input.projectId,
    ).first();
    if (!root)
      throw new ORPCError("NOT_FOUND", { message: "返信先が見つかりません" });
  }
  await validateAttachments(ctx, input.projectId, input.attachmentIds);
  for (const id of input.mentions)
    await validateAssignee(ctx, input.projectId, id);
  const id = crypto.randomUUID(),
    now = new Date().toISOString();
  const guard = writeGuard(
    ctx,
    input.projectId,
    input.attachmentIds,
    input.mentions,
  );
  if (input.rootMessageId) {
    guard.query +=
      " AND EXISTS(SELECT 1 FROM messages root WHERE root.id=? AND root.project_id=? AND NOT EXISTS(SELECT 1 FROM message_replies WHERE message_id=root.id))";
    guard.values.push(input.rootMessageId, input.projectId);
  }
  const result = await atomic(ctx, "message.create", input, guard, { id }, [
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
    ...(input.rootMessageId
      ? [
          sql(
            ctx,
            "INSERT INTO message_replies(message_id,root_message_id,project_id) VALUES(?,?,?)",
            id,
            input.rootMessageId,
            input.projectId,
          ),
        ]
      : []),
    ...attachmentStatements(ctx, "message", id, input.attachmentIds),
    ...[...new Set(input.mentions)]
      .filter((u) => u !== ctx.user.id)
      .map((u) =>
        sql(
          ctx,
          "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,message_id,title,event_key,created_at,actor_id) SELECT ?,?,?,'mention',?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=?)",
          crypto.randomUUID(),
          u,
          input.projectId,
          id,
          `${ctx.user.name}さんからメンション`,
          `mention:${id}:${u}`,
          now,
          ctx.user.id,
          u,
          ctx.user.id,
        ),
      ),
  ]);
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
  await member(ctx, message.projectId);
  if (message.authorId !== ctx.user.id)
    throw new ORPCError("FORBIDDEN", {
      message: "メッセージを編集・削除できるのは投稿した本人だけです",
    });
  const result = await atomic(
    ctx,
    "message.edit",
    input,
    projectGuard(ctx, message.projectId),
    { id: input.id },
    [
      sql(
        ctx,
        "UPDATE messages SET body=?,version=version+1,updated_at=? WHERE id=? AND project_id=? AND author_id=? AND version=? AND deleted_at IS NULL",
        input.body,
        new Date().toISOString(),
        input.id,
        message.projectId,
        ctx.user.id,
        input.version,
      ),
    ],
    true,
  );
  notify(ctx, message.projectId);
  return result;
}

export async function deleteMessage(
  ctx: Context,
  input: { id: string; version: number; operationId: string },
) {
  const message = await sql(
    ctx,
    "SELECT project_id AS projectId,author_id AS authorId,deleted_at AS deletedAt FROM messages WHERE id=?",
    input.id,
  ).first<{ projectId: string; authorId: string; deletedAt: string | null }>();
  if (!message) throw new ORPCError("NOT_FOUND");
  await member(ctx, message.projectId);
  if (message.authorId !== ctx.user.id)
    throw new ORPCError("FORBIDDEN", {
      message: "メッセージを編集・削除できるのは投稿した本人だけです",
    });
  // Authorize retries too, but a lost response must not turn a successful delete
  // into an error. An operation ID cannot be reused with another input or user.
  const previous = await replayOperation<{ id: string }>(
    ctx,
    "message.delete",
    input,
  );
  if (previous) return previous;
  if (message.deletedAt) throw new ORPCError("NOT_FOUND");
  const now = new Date().toISOString();
  const [deleteUpdate, deleteLinks, deleteNotifications] = MESSAGE_DELETION_SQL;
  const deleteValues = messageDeletionValues(input.id, now);
  const result = await atomic(
    ctx,
    "message.delete",
    input,
    projectGuard(ctx, message.projectId),
    { id: input.id },
    [
      // Keep the sequence and thread links so other people's replies and linked
      // tasks survive. Erase the original text and mention identities.
      sql(
        ctx,
        `${deleteUpdate} AND project_id=? AND author_id=? AND version=?`,
        ...deleteValues[0],
        message.projectId,
        ctx.user.id,
        input.version,
      ),
      sql(ctx, deleteLinks, ...deleteValues[1]),
      sql(ctx, deleteNotifications, ...deleteValues[2]),
    ],
    true,
  );
  notify(ctx, message.projectId);
  return result;
}
