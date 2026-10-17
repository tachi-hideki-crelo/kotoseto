import { ORPCError } from "@orpc/server";
import type {
  Attachment,
  ChatPage,
  ChatThreadPage,
  ThreadMessage,
} from "@taskroom/shared";
import type { Context } from "./context";
import { attachmentCutoff, member, rows, sql } from "./services";

type Stored = Omit<ThreadMessage, "mentions"> & { mentions: string };
const columns = `m.id,m.project_id AS projectId,m.author_id AS authorId,m.body,
  m.version,m.created_at AS createdAt,m.updated_at AS updatedAt,m.deleted_at AS deletedAt,m.mentions,
  t.id AS taskId,mp.sequence,COALESCE(link.root_message_id,m.id) AS threadRootId,
  (SELECT COUNT(*) FROM message_replies replies WHERE replies.root_message_id=m.id) AS replyCount,
  (SELECT MAX(reply.created_at) FROM message_replies replies JOIN messages reply ON reply.id=replies.message_id WHERE replies.root_message_id=m.id) AS lastReplyAt`;
const joins = `FROM messages m JOIN message_positions mp ON mp.message_id=m.id
  LEFT JOIN message_replies link ON link.message_id=m.id
  LEFT JOIN tasks t ON t.source_message_id=m.id`;
const access = `EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=m.project_id AND pm.user_id=?)`;
const decode = (message: Stored): ThreadMessage => ({
  ...message,
  mentions: JSON.parse(message.mentions) as string[],
});

async function attachments(ctx: Context, projectId: string, ids: string[]) {
  if (!ids.length) return [];
  return rows<Attachment>(
    ctx,
    `SELECT a.id,a.project_id AS projectId,a.name,a.mime,a.size,a.created_at AS createdAt,
      l.target_type AS targetType,l.target_id AS targetId
    FROM attachments a JOIN attachment_links l ON l.attachment_id=a.id
    JOIN messages m ON m.id=l.target_id AND m.project_id=a.project_id
    WHERE a.project_id=? AND a.ready=1 AND l.target_type='message'
      AND l.target_id IN (SELECT value FROM json_each(?)) AND m.created_at>? AND m.deleted_at IS NULL
      AND ${access}`,
    projectId,
    JSON.stringify(ids),
    attachmentCutoff(),
    ctx.user.id,
  );
}

async function page(
  ctx: Context,
  projectId: string,
  records: Stored[],
  root?: ThreadMessage,
): Promise<ChatPage> {
  const selected = records.slice(0, 50).reverse().map(decode);
  return {
    messages: selected,
    nextBefore: records.length > 50 ? (selected[0]?.sequence ?? null) : null,
    attachments: await attachments(ctx, projectId, [
      ...(root ? [root.id] : []),
      ...selected.map((message) => message.id),
    ]),
  };
}

export async function listChatThreads(
  ctx: Context,
  input: { projectId: string; before?: number },
): Promise<ChatPage> {
  await member(ctx, input.projectId);
  const records = await rows<Stored>(
    ctx,
    `SELECT ${columns} ${joins} WHERE m.project_id=? AND ${access}
      AND link.message_id IS NULL ${input.before ? "AND mp.sequence<?" : ""}
      ORDER BY mp.sequence DESC LIMIT 51`,
    input.projectId,
    ctx.user.id,
    ...(input.before ? [input.before] : []),
  );
  return page(ctx, input.projectId, records);
}

export async function readChatThread(
  ctx: Context,
  input: { projectId: string; messageId: string; before?: number },
): Promise<ChatThreadPage> {
  await member(ctx, input.projectId);
  // Resolving any reply also lets notification and search links open old threads.
  const target = await sql(
    ctx,
    `SELECT COALESCE(link.root_message_id,m.id) AS rootId ${joins}
      WHERE m.id=? AND m.project_id=? AND ${access}`,
    input.messageId,
    input.projectId,
    ctx.user.id,
  ).first<{ rootId: string }>();
  if (!target) throw new ORPCError("NOT_FOUND");
  const record = await sql(
    ctx,
    `SELECT ${columns} ${joins} WHERE m.id=? AND m.project_id=? AND ${access}`,
    target.rootId,
    input.projectId,
    ctx.user.id,
  ).first<Stored>();
  if (!record) throw new ORPCError("NOT_FOUND");
  const root = decode(record);
  const replies = await rows<Stored>(
    ctx,
    `SELECT ${columns} ${joins} WHERE link.root_message_id=? AND m.project_id=?
      AND ${access} ${input.before ? "AND mp.sequence<?" : ""}
      ORDER BY mp.sequence DESC LIMIT 51`,
    root.id,
    input.projectId,
    ctx.user.id,
    ...(input.before ? [input.before] : []),
  );
  return { root, ...(await page(ctx, input.projectId, replies, root)) };
}

export async function searchChatThreads(
  ctx: Context,
  input: { projectId: string; query: string },
) {
  await member(ctx, input.projectId);
  const records = await rows<Stored>(
    ctx,
    `SELECT ${columns} ${joins} WHERE m.project_id=? AND ${access}
      AND m.deleted_at IS NULL AND instr(lower(m.body),lower(?))>0 ORDER BY mp.sequence DESC LIMIT 51`,
    input.projectId,
    ctx.user.id,
    input.query,
  );
  const messages = records.slice(0, 50).map(decode);
  return {
    messages,
    truncated: records.length > 50,
    attachments: await attachments(
      ctx,
      input.projectId,
      messages.map((m) => m.id),
    ),
  };
}
