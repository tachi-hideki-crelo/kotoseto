import { ORPCError } from "@orpc/server";
import type { Context } from "./context";
import { profileImageSql, profilePersonJoins } from "./profile";
import { atomic, notify, replayOperation, rows, sql } from "./services";

const NOT_FOUND = "見つかりません";

// Whether blockerId has blocked blockedId.
export async function isBlocking(
  ctx: Context,
  blockerId: string,
  blockedId: string,
) {
  return Boolean(
    await sql(
      ctx,
      "SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=?",
      blockerId,
      blockedId,
    ).first(),
  );
}

// Whether blockerId has blocked the account registered under this address (a
// pending invitation or an email-only friend row has no user id yet).
export async function isBlockingEmail(
  ctx: Context,
  blockerId: string,
  email: string,
) {
  return Boolean(
    await sql(
      ctx,
      "SELECT 1 FROM user_blocks b JOIN user u ON u.id=b.blocked_id WHERE b.blocker_id=? AND lower(u.email)=?",
      blockerId,
      email.toLowerCase(),
    ).first(),
  );
}

// Whether the account registered under this address has blocked blockedId.
export async function emailBlocksUser(
  ctx: Context,
  email: string,
  blockedId: string,
) {
  return Boolean(
    await sql(
      ctx,
      "SELECT 1 FROM user u JOIN user_blocks b ON b.blocker_id=u.id AND b.blocked_id=? WHERE lower(u.email)=?",
      blockedId,
      email.toLowerCase(),
    ).first(),
  );
}

// True when the viewer may block this person: they share a project now, are in
// the viewer's friends, hold a pending invitation addressed to the viewer's
// email, or wrote a message (deleted ones too) in a project the viewer belongs
// to, so a former member who posted there can still be blocked. Anyone else is
// indistinguishable from an account that does not exist.
export function relatedPerson(
  viewerId: string,
  userId: string,
  viewerEmail: string,
): { sql: string; values: unknown[] } {
  return {
    sql: `(EXISTS(SELECT 1 FROM project_members mine JOIN project_members peer ON peer.project_id=mine.project_id WHERE mine.user_id=? AND peer.user_id=?)
    OR EXISTS(SELECT 1 FROM friends WHERE user_id=? AND contact_user_id=?)
    OR EXISTS(SELECT 1 FROM invitations WHERE lower(email)=? AND inviter_id=? AND accepted_by IS NULL AND revoked=0 AND expires_at>?)
    OR EXISTS(SELECT 1 FROM messages msg JOIN project_members mine ON mine.project_id=msg.project_id WHERE mine.user_id=? AND msg.author_id=?))`,
    values: [
      viewerId,
      userId,
      viewerId,
      userId,
      viewerEmail.toLowerCase(),
      userId,
      new Date().toISOString(),
      viewerId,
      userId,
    ],
  };
}

// Blocking is one batch: record it, drop what the person caused for the
// viewer and remove the friend row. Their pending invitations are left alone
// (revoking would show them the block); they are only hidden from the viewer.
export function blockStatements(ctx: Context, blockedId: string) {
  return [
    sql(
      ctx,
      "INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)",
      ctx.user.id,
      blockedId,
      new Date().toISOString(),
    ),
    sql(
      ctx,
      "DELETE FROM notifications WHERE user_id=? AND actor_id=?",
      ctx.user.id,
      blockedId,
    ),
    sql(
      ctx,
      // Rows saved only by address (a pending invitation) carry no user id.
      "DELETE FROM friends WHERE user_id=? AND (contact_user_id=? OR lower(email)=(SELECT lower(email) FROM user WHERE id=?))",
      ctx.user.id,
      blockedId,
      blockedId,
    ),
  ];
}

export async function listBlocks(ctx: Context) {
  return rows<{
    userId: string;
    name: string;
    image: string | null;
    createdAt: string;
  }>(
    ctx,
    `SELECT b.blocked_id AS userId,COALESCE(p.name,u.name) AS name,${profileImageSql} AS image,b.created_at AS createdAt FROM user_blocks b JOIN user u ON u.id=b.blocked_id ${profilePersonJoins} WHERE b.blocker_id=? ORDER BY b.created_at DESC,b.blocked_id`,
    ctx.user.id,
  );
}

export async function addBlock(
  ctx: Context,
  input: { userId: string; operationId: string },
) {
  if (input.userId === ctx.user.id)
    throw new ORPCError("BAD_REQUEST", { message: "自分はブロックできません" });
  const prior = await replayOperation<{ ok: true }>(ctx, "block.add", input);
  if (prior) return prior;
  // An existing block always succeeds, even when the relation has since gone.
  const related = relatedPerson(ctx.user.id, input.userId, ctx.user.email);
  const allowed = await sql(
    ctx,
    `SELECT 1 AS ok WHERE EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=?) OR ${related.sql}`,
    ctx.user.id,
    input.userId,
    ...related.values,
  ).first();
  if (!allowed) throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
  const result = await atomic(
    ctx,
    "block.add",
    input,
    { query: "SELECT 1", values: [] },
    { ok: true as const },
    blockStatements(ctx, input.userId),
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}

export async function removeBlock(
  ctx: Context,
  input: { userId: string; operationId: string },
) {
  const result = await atomic(
    ctx,
    "block.remove",
    input,
    { query: "SELECT 1", values: [] },
    { ok: true as const },
    [
      sql(
        ctx,
        "DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?",
        ctx.user.id,
        input.userId,
      ),
    ],
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}
