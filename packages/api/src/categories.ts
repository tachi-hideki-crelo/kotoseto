import { ORPCError } from "@orpc/server";
import {
  type CategoryFields,
  categoryNameKey,
  MAX_PROJECT_CATEGORIES,
  type TaskCategory,
} from "@taskroom/shared";
import type { Context } from "./context";
import {
  atomic,
  member,
  notify,
  projectGuard,
  projectHost,
  projectHostGuard,
  replayOperation,
  rows,
  sql,
} from "./services";

const categoryColumns =
  "c.id,c.project_id AS projectId,c.name,c.emoji,c.color,c.position,c.version";

/** The categories of every project the person is in, each project's in order. */
export function readCategories(ctx: Context): Promise<TaskCategory[]> {
  return rows<TaskCategory>(
    ctx,
    `SELECT ${categoryColumns} FROM project_members m JOIN task_categories c ON c.project_id=m.project_id WHERE m.user_id=? ORDER BY c.project_id,c.position,c.id`,
    ctx.user.id,
  );
}

async function categoryProject(ctx: Context, id: string): Promise<string> {
  const row = await sql(
    ctx,
    "SELECT c.project_id AS projectId FROM task_categories c JOIN project_members m ON m.project_id=c.project_id AND m.user_id=? WHERE c.id=?",
    ctx.user.id,
    id,
  ).first<{ projectId: string }>();
  if (!row)
    throw new ORPCError("NOT_FOUND", { message: "カテゴリが見つかりません" });
  return row.projectId;
}

const sameName = () =>
  new ORPCError("CONFLICT", {
    message: "同じ名前のカテゴリがすでにあります",
  });
const tooMany = () =>
  new ORPCError("BAD_REQUEST", {
    message: `カテゴリは1つのプロジェクトに${MAX_PROJECT_CATEGORIES}個までです`,
  });

// The guard and the unique index hold the rules; this only puts a refusal in
// words. `except` is the category being renamed, which adds none.
async function explainRefusal(
  ctx: Context,
  projectId: string,
  name: string,
  except?: string,
) {
  const row = await sql(
    ctx,
    "SELECT COUNT(*) AS count,COALESCE(SUM(name_key=? AND id<>?),0) AS same FROM task_categories WHERE project_id=?",
    categoryNameKey(name),
    except ?? "",
    projectId,
  ).first<{ count: number; same: number }>();
  if (row?.same) throw sameName();
  if (!except && (row?.count ?? 0) >= MAX_PROJECT_CATEGORIES) throw tooMany();
}

// Answers a resent request with its stored result, also when that request was
// carried out only while this one was being checked. `check` refuses in words
// what the guard and the unique index would refuse in `write` without any.
async function resendable<T>(
  ctx: Context,
  kind: string,
  input: { operationId: string },
  check: () => Promise<unknown>,
  write: () => Promise<T>,
): Promise<T> {
  const prior = await replayOperation<T>(ctx, kind, input);
  if (prior) return prior;
  try {
    await check();
    return await write();
  } catch (error) {
    const stored = await replayOperation<T>(ctx, kind, input);
    if (stored) return stored;
    // What made the write fail may have come up after the check.
    await check();
    if (error instanceof Error && /UNIQUE constraint/.test(error.message))
      throw new ORPCError("CONFLICT", {
        message: "カテゴリが別の端末で更新されました。もう一度お試しください",
      });
    throw error;
  }
}

export async function createCategory(
  ctx: Context,
  input: CategoryFields & { projectId: string; operationId: string },
) {
  const kind = "category.create";
  const guard = projectGuard(ctx, input.projectId);
  guard.query +=
    " AND (SELECT COUNT(*) FROM task_categories WHERE project_id=?)<?";
  guard.values.push(input.projectId, MAX_PROJECT_CATEGORIES);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const check = async () => {
    await member(ctx, input.projectId);
    await explainRefusal(ctx, input.projectId, input.name);
  };
  return resendable(ctx, kind, input, check, () =>
    atomic(
      ctx,
      kind,
      input,
      guard,
      { id },
      [
        sql(
          ctx,
          "INSERT INTO task_categories(id,project_id,name,name_key,emoji,color,position,version,created_at,updated_at) SELECT ?,?,?,?,?,?,COALESCE(MAX(position),-1)+1,1,?,? FROM task_categories WHERE project_id=?",
          id,
          input.projectId,
          input.name,
          categoryNameKey(input.name),
          input.emoji,
          input.color,
          now,
          now,
          input.projectId,
        ),
      ],
      false,
      () => notify(ctx, input.projectId),
    ),
  );
}

export async function updateCategory(
  ctx: Context,
  input: CategoryFields & { id: string; version: number; operationId: string },
) {
  const kind = "category.update";
  let projectId = "";
  const check = async () => {
    projectId = await categoryProject(ctx, input.id);
    await explainRefusal(ctx, projectId, input.name, input.id);
  };
  return resendable(ctx, kind, input, check, () => {
    const guard = projectGuard(ctx, projectId);
    guard.query +=
      " AND EXISTS(SELECT 1 FROM task_categories WHERE id=? AND version=?)";
    guard.values.push(input.id, input.version);
    return atomic(
      ctx,
      kind,
      input,
      guard,
      { version: input.version + 1 },
      [
        sql(
          ctx,
          "UPDATE task_categories SET name=?,name_key=?,emoji=?,color=?,version=version+1,updated_at=? WHERE id=? AND version=?",
          input.name,
          categoryNameKey(input.name),
          input.emoji,
          input.color,
          new Date().toISOString(),
          input.id,
          input.version,
        ),
      ],
      true,
      () => notify(ctx, projectId),
    );
  });
}

/** Takes the category out of the tasks that had it. The tasks stay. */
export async function deleteCategory(
  ctx: Context,
  input: { id: string; operationId: string },
) {
  const kind = "category.delete";
  let projectId = "";
  const check = async () => {
    projectId = await categoryProject(ctx, input.id);
    await projectHost(ctx, projectId);
  };
  return resendable(ctx, kind, input, check, () =>
    atomic(
      ctx,
      kind,
      input,
      projectHostGuard(ctx, projectId),
      { deleted: true },
      [
        sql(
          ctx,
          "DELETE FROM task_categories WHERE id=? AND project_id=?",
          input.id,
          projectId,
        ),
        // The tasks' versions stay: an open task can still be saved, and the
        // save drops the category (keptCategoriesSql).
        sql(
          ctx,
          "UPDATE tasks SET category_ids=(SELECT json_group_array(value) FROM json_each(tasks.category_ids) WHERE value<>?) WHERE project_id=? AND EXISTS(SELECT 1 FROM json_each(tasks.category_ids) WHERE value=?)",
          input.id,
          projectId,
          input.id,
        ),
        sql(
          ctx,
          "UPDATE recurring_tasks SET template_json=json_set(template_json,'$.categoryIds',json((SELECT json_group_array(value) FROM json_each(recurring_tasks.template_json,'$.categoryIds') WHERE value<>?))) WHERE project_id=? AND EXISTS(SELECT 1 FROM json_each(recurring_tasks.template_json,'$.categoryIds') WHERE value=?)",
          input.id,
          projectId,
          input.id,
        ),
      ],
      true,
      () => notify(ctx, projectId),
    ),
  );
}

/** `ids`: all of the project's categories in the new order. */
export async function reorderCategories(
  ctx: Context,
  input: { projectId: string; ids: string[]; operationId: string },
) {
  await member(ctx, input.projectId);
  const ids = JSON.stringify(input.ids);
  // Made from another list than the saved one: say so instead of guessing
  // where the others go.
  const guard = projectGuard(ctx, input.projectId);
  guard.query +=
    " AND (SELECT COUNT(*) FROM task_categories WHERE project_id=?)=? AND (SELECT COUNT(*) FROM task_categories WHERE project_id=? AND id IN (SELECT value FROM json_each(?)))=?";
  guard.values.push(
    input.projectId,
    input.ids.length,
    input.projectId,
    ids,
    input.ids.length,
  );
  return atomic(
    ctx,
    "category.reorder",
    input,
    guard,
    { success: true },
    [
      sql(
        ctx,
        "UPDATE task_categories SET position=(SELECT key FROM json_each(?) WHERE value=task_categories.id),updated_at=? WHERE project_id=?",
        ids,
        new Date().toISOString(),
        input.projectId,
      ),
    ],
    false,
    () => notify(ctx, input.projectId),
  );
}

/** Adds another project's categories at the end, except names already there. */
export async function copyCategories(
  ctx: Context,
  input: { fromProjectId: string; projectId: string; operationId: string },
) {
  const kind = "category.copy";
  const check = () =>
    Promise.all([
      member(ctx, input.fromProjectId),
      member(ctx, input.projectId),
    ]);
  const missing =
    "FROM task_categories s WHERE s.project_id=? AND NOT EXISTS(SELECT 1 FROM task_categories d WHERE d.project_id=? AND d.name_key=s.name_key)";
  return resendable(ctx, kind, input, check, async () => {
    const found = await rows<{ id: string }>(
      ctx,
      `SELECT s.id ${missing} ORDER BY s.position,s.id`,
      input.fromProjectId,
      input.projectId,
    );
    const guard = projectGuard(ctx, input.projectId);
    const source = projectGuard(ctx, input.fromProjectId);
    // Exactly the ones found: no more, and none of them gone.
    guard.query += ` AND ${source.query} AND (SELECT COUNT(*) ${missing})=? AND (SELECT COUNT(*) ${missing} AND s.id IN (SELECT value FROM json_each(?)))=? AND (SELECT COUNT(*) FROM task_categories WHERE project_id=?)+?<=?`;
    guard.values.push(
      ...source.values,
      input.fromProjectId,
      input.projectId,
      found.length,
      input.fromProjectId,
      input.projectId,
      JSON.stringify(found.map(({ id }) => id)),
      found.length,
      input.projectId,
      found.length,
      MAX_PROJECT_CATEGORIES,
    );
    const count = await sql(
      ctx,
      "SELECT COUNT(*) AS count FROM task_categories WHERE project_id=?",
      input.projectId,
    ).first<{ count: number }>();
    if ((count?.count ?? 0) + found.length > MAX_PROJECT_CATEGORIES)
      throw tooMany();
    const now = new Date().toISOString();
    return atomic(
      ctx,
      kind,
      input,
      guard,
      { copied: found.length },
      [
        sql(
          ctx,
          "INSERT INTO task_categories(id,project_id,name,name_key,emoji,color,position,version,created_at,updated_at) SELECT json_extract(n.value,'$.id'),?,s.name,s.name_key,s.emoji,s.color,(SELECT COALESCE(MAX(position),-1)+1 FROM task_categories WHERE project_id=?)+n.key,1,?,? FROM json_each(?) n JOIN task_categories s ON s.id=json_extract(n.value,'$.from') AND s.project_id=?",
          input.projectId,
          input.projectId,
          now,
          now,
          JSON.stringify(
            found.map(({ id }) => ({ id: crypto.randomUUID(), from: id })),
          ),
          input.fromProjectId,
        ),
      ],
      false,
      () => notify(ctx, input.projectId),
    );
  });
}
