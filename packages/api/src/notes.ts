import { ORPCError } from "@orpc/server";
import {
  NOTE_PAGE_SIZE,
  type Note,
  type NoteFields,
  type NoteSummary,
} from "@taskroom/shared";
import type { Context } from "./context";
import { atomic, notify, rows, sql } from "./services";

const noteColumns =
  "n.id,n.title,n.body,n.version,n.created_at AS createdAt,n.updated_at AS updatedAt";
// Personal notes never inherit project or workspace membership. Even a team
// administrator must be the note's owner to read or change it.
export async function readNote(ctx: Context, id: string): Promise<Note> {
  const note = await sql(
    ctx,
    `SELECT ${noteColumns},CASE WHEN EXISTS(SELECT 1 FROM tasks t JOIN project_members pm ON pm.project_id=t.project_id WHERE t.id=n.task_id AND pm.user_id=n.user_id) THEN n.task_id ELSE NULL END AS taskId FROM personal_notes n WHERE n.id=? AND n.user_id=?`,
    id,
    ctx.user.id,
  ).first<Note>();
  if (!note)
    throw new ORPCError("NOT_FOUND", { message: "メモが見つかりません" });
  return note;
}
export async function listNotes(
  ctx: Context,
  input: {
    query?: string;
    cursor?: { updatedAt: string; id: string };
  },
) {
  const values: unknown[] = [ctx.user.id];
  let where = "n.user_id=?";
  if (input.query) {
    where += " AND instr(lower(n.title || char(10) || n.body),lower(?))>0";
    values.push(input.query);
  }
  if (input.cursor) {
    where += " AND (n.updated_at<? OR (n.updated_at=? AND n.id<?))";
    values.push(
      input.cursor.updatedAt,
      input.cursor.updatedAt,
      input.cursor.id,
    );
  }
  const all = await rows<NoteSummary>(
    ctx,
    `SELECT n.id,n.title,substr(n.body,1,120) AS preview,n.version,n.created_at AS createdAt,n.updated_at AS updatedAt FROM personal_notes n WHERE ${where} ORDER BY n.updated_at DESC,n.id DESC LIMIT ${NOTE_PAGE_SIZE + 1}`,
    ...values,
  );
  const notes = all.slice(0, NOTE_PAGE_SIZE);
  const last = notes.at(-1);
  return {
    notes,
    nextCursor:
      all.length > NOTE_PAGE_SIZE && last
        ? { updatedAt: last.updatedAt, id: last.id }
        : null,
  };
}
export async function createNote(
  ctx: Context,
  input: NoteFields & { operationId: string },
) {
  const id = crypto.randomUUID(),
    now = new Date().toISOString();
  const result = await atomic(
    ctx,
    "note.create",
    input,
    { query: "1", values: [] },
    { id },
    [
      sql(
        ctx,
        "INSERT INTO personal_notes(id,user_id,title,body,version,created_at,updated_at) VALUES(?,?,?,?,1,?,?)",
        id,
        ctx.user.id,
        input.title,
        input.body,
        now,
        now,
      ),
    ],
  );
  notifyNotes(ctx);
  return readNote(ctx, result.id);
}
// Memos are personal: tell this person's other open apps, which then refresh
// their home-screen widgets (the memo widget shows the newest memos).
function notifyNotes(ctx: Context) {
  notify(ctx, `user:${ctx.user.id}`);
}
export async function updateNote(
  ctx: Context,
  input: NoteFields & { id: string; version: number; operationId: string },
) {
  await atomic(
    ctx,
    "note.update",
    input,
    {
      query:
        "EXISTS(SELECT 1 FROM personal_notes WHERE id=? AND user_id=? AND version=?)",
      values: [input.id, ctx.user.id, input.version],
    },
    { id: input.id },
    [
      sql(
        ctx,
        "UPDATE personal_notes SET title=?,body=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=?",
        input.title,
        input.body,
        new Date().toISOString(),
        input.id,
        ctx.user.id,
        input.version,
      ),
    ],
    true,
  );
  notifyNotes(ctx);
  return readNote(ctx, input.id);
}
export async function deleteNote(
  ctx: Context,
  input: { id: string; version: number; operationId: string },
) {
  const result = await atomic(
    ctx,
    "note.delete",
    input,
    {
      query:
        "EXISTS(SELECT 1 FROM personal_notes WHERE id=? AND user_id=? AND version=?)",
      values: [input.id, ctx.user.id, input.version],
    },
    { deleted: true },
    [
      sql(
        ctx,
        "DELETE FROM personal_notes WHERE id=? AND user_id=? AND version=?",
        input.id,
        ctx.user.id,
        input.version,
      ),
    ],
    true,
  );
  notifyNotes(ctx);
  return result;
}
