import { ORPCError } from "@orpc/server";
import {
  TASK_DRAFT_LIMIT,
  type TaskDraft,
  type TaskDraftFields,
  taskDraftFieldsSchema,
} from "@taskroom/shared";
import type { Context } from "./context";
import { atomic, notify, OPERATION_REUSED, rows, sql } from "./services";

// Drafts are personal, like memos: only their owner reads or changes them.
// The project a draft names is kept only while its owner is in it: a project
// the person cannot use is stored and returned as none, and a deleted
// project's drafts lose it (ON DELETE SET NULL).
interface DraftRow {
  id: string;
  projectId: string | null;
  data: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
// The stored JSON may be much longer than the text typed: newlines, quotes
// and control characters are escaped. The table allows 100000 characters,
// enough for the longest fields even when fully escaped. The check here
// counts UTF-16 units (an emoji is 2) while SQLite's length() counts
// characters (an emoji is 1), so this check is the stricter of the two.
export const TASK_DRAFT_DATA_LIMIT = 100000;
// The project only while its owner is still in it.
const draftColumns =
  "id,CASE WHEN EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=task_drafts.project_id AND m.user_id=task_drafts.user_id) THEN project_id END AS projectId,data,version,created_at AS createdAt,updated_at AS updatedAt";
// What a write returns: the row as stored (its project was checked when it
// was written).
const writtenColumns =
  "id,project_id AS projectId,data,version,created_at AS createdAt,updated_at AS updatedAt";
function writtenDraft(results: D1Result[]) {
  for (const result of results) {
    const row = (result.results as DraftRow[] | undefined)?.find(
      (item) => item && "createdAt" in item && "data" in item,
    );
    if (row) return toDraft(row);
  }
  return undefined;
}
// The project to store: the one asked for when the person is in it, else none.
const memberProject =
  "(SELECT p.id FROM projects p WHERE p.id=? AND EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=?))";

function parseData(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
function toDraft(row: DraftRow): TaskDraft {
  // One unreadable row never fails the whole list.
  const parsed = taskDraftFieldsSchema.safeParse(parseData(row.data));
  if (!parsed.success)
    // Writes go through the schema, so this means stored data went wrong.
    console.warn(
      JSON.stringify({ event: "task_draft_unreadable", id: row.id }),
    );
  return {
    id: row.id,
    projectId: row.projectId,
    // Rows are written through the schema; an unreadable one shows empty.
    fields: parsed.success ? parsed.data : taskDraftFieldsSchema.parse({}),
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listDrafts(ctx: Context) {
  const drafts = await rows<DraftRow>(
    ctx,
    `SELECT ${draftColumns} FROM task_drafts WHERE user_id=? ORDER BY updated_at DESC,id DESC LIMIT ${TASK_DRAFT_LIMIT}`,
    ctx.user.id,
  );
  return { drafts: drafts.map(toDraft) };
}

// The fields as stored, refused when longer than the table allows.
export function draftData(fields: TaskDraftFields) {
  const data = JSON.stringify(fields);
  if (data.length > TASK_DRAFT_DATA_LIMIT)
    throw new ORPCError("BAD_REQUEST", {
      message: "下書きが長すぎるため保存できません。説明を短くしてください",
    });
  return data;
}

export async function readDraft(ctx: Context, id: string) {
  const row = await sql(
    ctx,
    `SELECT ${draftColumns} FROM task_drafts WHERE id=? AND user_id=?`,
    id,
    ctx.user.id,
  ).first<DraftRow>();
  if (!row)
    throw new ORPCError("NOT_FOUND", { message: "下書きが見つかりません" });
  return toDraft(row);
}

// Tell this person's other open apps, so their draft lists stay current.
// Only a change made now is told: a replayed request changed nothing.
function notifyDrafts(ctx: Context) {
  notify(ctx, `user:${ctx.user.id}`);
}

export async function saveDraft(
  ctx: Context,
  input: {
    id?: string;
    version?: number;
    projectId: string | null;
    fields: TaskDraftFields;
    operationId: string;
  },
): Promise<TaskDraft> {
  const now = new Date().toISOString();
  // An id names the draft to update and its version the one it is based on:
  // one without the other is refused, never taken for a new draft.
  if (Boolean(input.id) !== Boolean(input.version))
    throw new ORPCError("BAD_REQUEST", {
      message: "下書きの版を指定してください",
    });
  const data = draftData(input.fields);
  if (input.id && input.version) {
    const { id, version } = input;
    let written: TaskDraft | undefined;
    await atomic(
      ctx,
      "draft.update",
      input,
      {
        query:
          "EXISTS(SELECT 1 FROM task_drafts WHERE id=? AND user_id=? AND version=?)",
        values: [id, ctx.user.id, version],
      },
      { id },
      [
        sql(
          ctx,
          // An older client leaves the categories out: the draft keeps them.
          `UPDATE task_drafts SET project_id=${memberProject},data=${input.fields.categoryIds ? "?" : "json_patch(?,json_object('categoryIds',json_extract(data,'$.categoryIds')))"},version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=? RETURNING ${writtenColumns}`,
          input.projectId,
          ctx.user.id,
          data,
          now,
          id,
          ctx.user.id,
          version,
        ),
      ],
      true,
      (results) => {
        written = writtenDraft(results);
        notifyDrafts(ctx);
      },
    );
    // A save made now answers with exactly what it wrote, even if another
    // device changed or deleted the draft right after.
    if (written) return written;
    return asWritten(await readDraft(ctx, id), version + 1, input.fields, now);
  }
  // An early, readable answer at the limit. The atomic guard below is what
  // enforces it. A resend of a create that already ran is skipped here (its
  // operation exists) so it replays its result instead of failing at a limit
  // its own draft now fills.
  const count = await sql(
    ctx,
    "SELECT COUNT(*) AS count FROM task_drafts WHERE user_id=? AND NOT EXISTS(SELECT 1 FROM operations WHERE id=? AND user_id=?)",
    ctx.user.id,
    input.operationId,
    ctx.user.id,
  ).first<{ count: number }>();
  if ((count?.count ?? 0) >= TASK_DRAFT_LIMIT) throw draftLimitError();
  const id = crypto.randomUUID();
  let written: TaskDraft | undefined;
  const result = await atomic(
    ctx,
    "draft.create",
    input,
    {
      query: "(SELECT COUNT(*) FROM task_drafts WHERE user_id=?)<?",
      values: [ctx.user.id, TASK_DRAFT_LIMIT],
    },
    { id },
    [
      sql(
        ctx,
        `INSERT INTO task_drafts(id,user_id,project_id,data,version,created_at,updated_at) VALUES(?,?,${memberProject},?,1,?,?) RETURNING ${writtenColumns}`,
        id,
        ctx.user.id,
        input.projectId,
        ctx.user.id,
        data,
        now,
        now,
      ),
    ],
    false,
    (results) => {
      written = writtenDraft(results);
      notifyDrafts(ctx);
    },
  ).catch(async (error) => {
    // Another save reached the limit first: say so, not a generic conflict.
    if (
      error instanceof ORPCError &&
      error.code === "CONFLICT" &&
      error.message !== OPERATION_REUSED &&
      (await draftCount(ctx)) >= TASK_DRAFT_LIMIT
    )
      throw draftLimitError();
    throw error;
  });
  if (written) return written;
  // A replayed creation reads the draft; one deleted since answers NOT_FOUND,
  // which tells the client to save again under a new operation.
  return asWritten(await readDraft(ctx, result.id), 1, input.fields, now);
}

// The draft as a replayed save left it. Another device may have changed it
// again since; the version written stays the client's base, so its next save
// meets that change as a conflict (and keeps its input as a new draft) instead
// of overwriting it unseen. Only the client's own input and version are put
// back: the project and creation time are the stored ones, since the project
// this save kept (after its membership check) is no longer known here, and the
// client uses the answer only for its id and version.
export function asWritten(
  draft: TaskDraft,
  version: number,
  fields: TaskDraftFields,
  now: string,
): TaskDraft {
  return draft.version === version
    ? draft
    : { ...draft, version, fields, updatedAt: now };
}

function draftLimitError() {
  return new ORPCError("BAD_REQUEST", {
    message: `下書きは${TASK_DRAFT_LIMIT}件までです。使わない下書きを削除してください`,
  });
}
async function draftCount(ctx: Context) {
  const row = await sql(
    ctx,
    "SELECT COUNT(*) AS count FROM task_drafts WHERE user_id=?",
    ctx.user.id,
  ).first<{ count: number }>();
  return row?.count ?? 0;
}

export async function deleteDraft(
  ctx: Context,
  input: { id: string; version: number; operationId: string },
) {
  const result = await atomic(
    ctx,
    "draft.delete",
    input,
    {
      query:
        "EXISTS(SELECT 1 FROM task_drafts WHERE id=? AND user_id=? AND version=?)",
      values: [input.id, ctx.user.id, input.version],
    },
    { deleted: true },
    [
      sql(
        ctx,
        "DELETE FROM task_drafts WHERE id=? AND user_id=? AND version=?",
        input.id,
        ctx.user.id,
        input.version,
      ),
    ],
    true,
    () => notifyDrafts(ctx),
  );
  return result;
}
