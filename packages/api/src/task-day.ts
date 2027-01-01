import {
  type CompletedTaskVisibility,
  categoryFilter,
  TASK_SUMMARY_PAGE_SIZE,
  tokyoDate,
  type ViewConfig,
  viewSelections,
} from "@taskroom/shared";
import { readCategories } from "./categories";
import { completedVisibilitySql } from "./completed-visibility";
import type { Context } from "./context";
import { member, sql, type TaskRow, taskColumns, toTask } from "./services";

export async function tasksForDay(
  ctx: Context,
  input: {
    date: string;
    projectId?: string;
    mine: boolean;
    view?: ViewConfig;
    query?: string;
    at?: string;
    completedTaskVisibility?: CompletedTaskVisibility;
    cursor?: { updatedAt: string; id: string };
  },
) {
  if (input.projectId) await member(ctx, input.projectId);
  const conditions = [
    "project_id IN (SELECT project_id FROM project_members WHERE user_id=?)",
    "coalesce(start_date,date(start_at,'+9 hours'),due_date,date(due_at,'+9 hours'))<=? AND coalesce(due_date,date(due_at,'+9 hours'),start_date,date(start_at,'+9 hours'))>=?",
  ];
  const values: unknown[] = [ctx.user.id, input.date, input.date];
  const now = input.at ? new Date(input.at) : new Date();
  const visibility = completedVisibilitySql(
    input.completedTaskVisibility ?? "keep",
  );
  if (visibility) {
    conditions.push(visibility);
    if (input.completedTaskVisibility !== "immediate")
      values.push(now.toISOString());
  }
  const match = (column: string, selected: string[]) => {
    if (selected.length) {
      conditions.push(`${column} IN (${selected.map(() => "?").join(",")})`);
      values.push(...selected);
    }
  };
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
  if (input.view) {
    const selected = viewSelections(input.view);
    match("project_id", selected.projectIds);
    match("status", selected.statuses);
    match("priority", selected.priorities);
    const category = selected.categoryIds.length
      ? categoryFilter(selected.categoryIds, await readCategories(ctx))
      : null;
    if (category) {
      conditions.push(
        `(EXISTS(SELECT 1 FROM json_each(tasks.category_ids) WHERE value IN (SELECT value FROM json_each(?)))${category.none ? " OR json_array_length(category_ids)=0" : ""})`,
      );
      values.push(JSON.stringify([...category.ids]));
    }
    if (selected.assignees.length) {
      const assignees: string[] = [];
      for (const item of selected.assignees) {
        if (item === "unassigned") assignees.push("assignee_id IS NULL");
        else {
          assignees.push("assignee_id=?");
          values.push(item === "me" ? ctx.user.id : item.slice(5));
        }
      }
      conditions.push(`(${assignees.join(" OR ")})`);
    }
    if (selected.periods.length) {
      const today = tokyoDate(now);
      const week = tokyoDate(new Date(now.getTime() + 6 * 86400000));
      const periods: string[] = [];
      for (const period of selected.periods) {
        if (period === "today") {
          periods.push("coalesce(due_date,date(due_at,'+9 hours'))=?");
          values.push(today);
        } else if (period === "week") {
          periods.push(
            "coalesce(due_date,date(due_at,'+9 hours')) BETWEEN ? AND ?",
          );
          values.push(today, week);
        } else if (period === "none") {
          periods.push("due_date IS NULL AND due_at IS NULL");
        } else {
          periods.push(
            "status<>'done' AND ((due_at IS NOT NULL AND julianday(due_at)<julianday(?)) OR (due_at IS NULL AND due_date<?))",
          );
          values.push(now.toISOString(), today);
        }
      }
      conditions.push(
        `(${periods.map((period) => `(${period})`).join(" OR ")})`,
      );
    }
  }
  const count = sql(
    ctx,
    `SELECT COUNT(*) AS total FROM tasks WHERE ${conditions.join(" AND ")}`,
    ...values,
  );
  if (input.cursor) {
    conditions.push("(updated_at<? OR (updated_at=? AND id<?))");
    const time = new Date(input.cursor.updatedAt).toISOString();
    values.push(time, time, input.cursor.id);
  }
  const [counts, page] = await ctx.env.DB.batch([
    count,
    sql(
      ctx,
      `SELECT ${taskColumns} FROM tasks WHERE ${conditions.join(" AND ")} ORDER BY updated_at DESC,id DESC LIMIT ${TASK_SUMMARY_PAGE_SIZE + 1}`,
      ...values,
    ),
  ]);
  const records = page.results as unknown as TaskRow[];
  const tasks = records.slice(0, TASK_SUMMARY_PAGE_SIZE).map(toTask);
  const last = tasks.at(-1);
  return {
    tasks,
    total: (counts.results[0] as { total: number }).total,
    nextCursor:
      records.length > TASK_SUMMARY_PAGE_SIZE && last
        ? { updatedAt: last.updatedAt, id: last.id }
        : null,
  };
}
