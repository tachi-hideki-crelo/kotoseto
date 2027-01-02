import { ORPCError } from "@orpc/server";
import {
  nextRecurrenceIndex,
  type RecurringTask,
  type RecurringTaskEdit,
  recurrenceDates,
  recurrenceRuleSchema,
  taskFieldsSchema,
  tokyoDate,
} from "@taskroom/shared";
import type { Context } from "./context";
import {
  atomic,
  keptCategoriesSql,
  member,
  notify,
  projectGuard,
  replayOperation,
  rows,
  sql,
  writeGuard,
} from "./services";

export const recurringColumns =
  "r.id,r.project_id AS projectId,r.creator_id AS creatorId,r.template_json AS templateJson,r.unit,r.interval,r.advance_days AS advanceDays,r.active,r.next_occurrence AS nextOccurrence,r.next_add_date AS nextAddDate,r.version,r.created_at AS createdAt,r.updated_at AS updatedAt,EXISTS(SELECT 1 FROM project_members creator WHERE creator.project_id=r.project_id AND creator.user_id=r.creator_id) AS canRun";
export interface RecurringRow {
  id: string;
  projectId: string;
  creatorId: string;
  templateJson: string;
  unit: "day" | "week" | "month" | "year";
  interval: number;
  advanceDays: number;
  active: number;
  nextOccurrence: number;
  nextAddDate: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  canRun: number;
}
export function parseRecurringRow(row: RecurringRow): RecurringTask {
  try {
    return {
      id: row.id,
      projectId: row.projectId,
      creatorId: row.creatorId,
      template: taskFieldsSchema.parse(JSON.parse(row.templateJson)),
      rule: recurrenceRuleSchema.parse({
        unit: row.unit,
        interval: row.interval,
        advanceDays: row.advanceDays,
      }),
      active: row.active === 1,
      canRun: row.canRun === 1,
      nextOccurrence: row.nextOccurrence,
      nextAddDate: row.nextAddDate,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  } catch {
    // Cron error messages must never include stored descriptions or raw JSON.
    throw new Error("RecurringTaskStoredDataInvalid");
  }
}
export async function listRecurringTasks(
  ctx: Context,
  input: { projectId?: string; cursor?: string },
) {
  if (input.projectId) await member(ctx, input.projectId);
  const result = await rows<RecurringRow>(
    ctx,
    `SELECT ${recurringColumns} FROM recurring_tasks r JOIN project_members m ON m.project_id=r.project_id AND m.user_id=? WHERE (? IS NULL OR r.project_id=?) AND (? IS NULL OR r.id>?) ORDER BY r.id LIMIT 51`,
    ctx.user.id,
    input.projectId ?? null,
    input.projectId ?? null,
    input.cursor ?? null,
    input.cursor ?? null,
  );
  const page = result.slice(0, 50);
  return {
    tasks: page.map(parseRecurringRow),
    nextCursor: result.length > 50 ? (page.at(-1)?.id ?? null) : null,
  };
}
export async function setRecurringActive(
  ctx: Context,
  input: { id: string; version: number; active: boolean; operationId: string },
) {
  const row = await sql(
    ctx,
    `SELECT ${recurringColumns} FROM recurring_tasks r JOIN project_members m ON m.project_id=r.project_id AND m.user_id=? WHERE r.id=?`,
    ctx.user.id,
    input.id,
  ).first<RecurringRow>();
  if (!row)
    throw new ORPCError("NOT_FOUND", { message: "定期タスクが見つかりません" });
  const record = parseRecurringRow(row);
  // Reasserting an active schedule must not discard a delayed Cron backlog.
  // A stopped schedule or one whose creator left still uses resume semantics.
  const resuming = input.active && (!record.active || !record.canRun);
  const index = resuming
    ? nextRecurrenceIndex(
        record.template,
        record.rule,
        tokyoDate(),
        record.nextOccurrence,
      )
    : record.nextOccurrence;
  const dates =
    index === null
      ? null
      : recurrenceDates(record.template, record.rule, index);
  if (input.active && !dates)
    throw new ORPCError("BAD_REQUEST", {
      message: "次回の期限を計算できません",
    });
  const guard = projectGuard(ctx, row.projectId);
  guard.query +=
    " AND EXISTS(SELECT 1 FROM recurring_tasks WHERE id=? AND version=?)";
  guard.values.push(input.id, input.version);
  const result = await atomic(
    ctx,
    "recurring.active",
    input,
    guard,
    { version: input.version + 1 },
    [
      sql(
        ctx,
        "UPDATE recurring_tasks SET active=?,creator_id=?,next_occurrence=?,next_add_date=?,version=version+1,updated_at=? WHERE id=? AND version=?",
        input.active ? 1 : 0,
        input.active ? ctx.user.id : row.creatorId,
        index ?? row.nextOccurrence,
        input.active ? (dates?.addDate ?? null) : row.nextAddDate,
        new Date().toISOString(),
        input.id,
        input.version,
      ),
    ],
    true,
  );
  notify(ctx, row.projectId);
  return result;
}
export async function updateRecurringTask(
  ctx: Context,
  input: RecurringTaskEdit & {
    id: string;
    version: number;
    operationId: string;
  },
) {
  const row = await sql(
    ctx,
    `SELECT ${recurringColumns} FROM recurring_tasks r JOIN project_members m ON m.project_id=r.project_id AND m.user_id=? WHERE r.id=?`,
    ctx.user.id,
    input.id,
  ).first<RecurringRow>();
  if (!row)
    throw new ORPCError("NOT_FOUND", { message: "定期タスクが見つかりません" });
  const record = parseRecurringRow(row);
  const template = taskFieldsSchema.parse({
    ...record.template,
    title: input.title,
    description: input.description,
    priority: input.priority,
    assigneeId: input.assigneeId,
    ...(input.categoryIds ? { categoryIds: input.categoryIds } : {}),
  });
  const rule = recurrenceRuleSchema.parse({
    ...record.rule,
    advanceDays: input.advanceDays,
  });
  // Only the addition date of the queued occurrence moves. A stopped schedule
  // recalculates it when resumed, so its stored date is kept.
  const nextAddDate =
    record.active && row.nextAddDate !== null
      ? (recurrenceDates(template, rule, record.nextOccurrence)?.addDate ??
        null)
      : row.nextAddDate;
  if (record.active && row.nextAddDate !== null && !nextAddDate)
    throw new ORPCError("BAD_REQUEST", {
      message: "次回の追加日を計算できません",
    });
  const guard = writeGuard(
    ctx,
    row.projectId,
    [],
    input.assigneeId ? [input.assigneeId] : [],
  );
  guard.query +=
    " AND EXISTS(SELECT 1 FROM recurring_tasks WHERE id=? AND version=?)";
  guard.values.push(input.id, input.version);
  const result = await atomic(
    ctx,
    "recurring.update",
    input,
    guard,
    { version: input.version + 1 },
    [
      sql(
        ctx,
        // Only categories that still exist, also when they were left unchanged.
        `UPDATE recurring_tasks SET template_json=${template.categoryIds ? `json_set(?,'$.categoryIds',json(${keptCategoriesSql("?", "?")}))` : "?"},advance_days=?,next_add_date=?,version=version+1,updated_at=? WHERE id=? AND version=?`,
        JSON.stringify(template),
        ...(template.categoryIds
          ? [row.projectId, JSON.stringify(template.categoryIds)]
          : []),
        rule.advanceDays,
        nextAddDate,
        new Date().toISOString(),
        input.id,
        input.version,
      ),
    ],
    true,
  );
  notify(ctx, row.projectId);
  return result;
}
export async function deleteRecurringTask(
  ctx: Context,
  input: { id: string; version: number; operationId: string },
) {
  const prior = await replayOperation<{ projectId: string; deleted: boolean }>(
    ctx,
    "recurring.delete",
    input,
  );
  if (prior) return prior;
  const row = await sql(
    ctx,
    "SELECT r.project_id AS projectId FROM recurring_tasks r JOIN project_members m ON m.project_id=r.project_id AND m.user_id=? WHERE r.id=?",
    ctx.user.id,
    input.id,
  ).first<{ projectId: string }>();
  if (!row)
    throw new ORPCError("NOT_FOUND", { message: "定期タスクが見つかりません" });
  const guard = projectGuard(ctx, row.projectId);
  guard.query +=
    " AND EXISTS(SELECT 1 FROM recurring_tasks WHERE id=? AND version=?)";
  guard.values.push(input.id, input.version);
  const result = await atomic(
    ctx,
    "recurring.delete",
    input,
    guard,
    { projectId: row.projectId, deleted: true },
    [
      sql(
        ctx,
        "DELETE FROM recurring_tasks WHERE id=? AND version=?",
        input.id,
        input.version,
      ),
    ],
    true,
  );
  notify(ctx, row.projectId);
  return result;
}
