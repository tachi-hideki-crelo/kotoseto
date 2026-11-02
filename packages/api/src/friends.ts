import { ORPCError } from "@orpc/server";
import type {
  Friend,
  FriendCandidate,
  FriendSource,
  ReceivedInvitation,
} from "@taskroom/shared";
import { isBlocking, isBlockingEmail } from "./blocks";
import type { Context } from "./context";
import { profileImageSql, profilePersonJoins } from "./profile";
import { atomic, member, notify, rows, sql } from "./services";

type Cursor = { createdAt: string; id: string };
export async function getFriend(ctx: Context, input: { id: string }) {
  return {
    friend: await sql(
      ctx,
      `SELECT f.id,COALESCE(u.email,f.email) AS email,COALESCE(p.name,u.name,f.email) AS name,${profileImageSql} AS image,f.contact_user_id AS userId,f.created_at AS createdAt FROM friends f LEFT JOIN user u ON u.id=f.contact_user_id ${profilePersonJoins} WHERE f.user_id=? AND f.id=?`,
      ctx.user.id,
      input.id,
    ).first<Friend>(),
  };
}
export async function listFriends(ctx: Context, input: { cursor?: Cursor }) {
  const records = await rows<Friend>(
    ctx,
    `SELECT f.id,COALESCE(u.email,f.email) AS email,COALESCE(p.name,u.name,f.email) AS name,${profileImageSql} AS image,f.contact_user_id AS userId,f.created_at AS createdAt FROM friends f LEFT JOIN user u ON u.id=f.contact_user_id ${profilePersonJoins} WHERE f.user_id=? ${input.cursor ? "AND (f.created_at<? OR (f.created_at=? AND f.id<?))" : ""} ORDER BY f.created_at DESC,f.id DESC LIMIT 51`,
    ctx.user.id,
    ...(input.cursor
      ? [input.cursor.createdAt, input.cursor.createdAt, input.cursor.id]
      : []),
  );
  const friends = records.slice(0, 50),
    last = friends.at(-1);
  return {
    friends,
    nextCursor:
      records.length > 50 && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  };
}

const NOT_FOUND = "見つかりません";

// A contact can only come from a server-verified shared project or an invitation
// involving this account. There is no lookup of arbitrary registered addresses.
export async function invitationFriend(
  ctx: Context,
  id: string,
): Promise<FriendCandidate & { userId: string | null }> {
  const row = await sql(
    ctx,
    `SELECT i.email,i.accepted_by AS acceptedBy,i.inviter_id AS inviterId FROM invitations i WHERE i.id=? AND (i.inviter_id=? OR (i.accepted_by=? AND lower(i.email)=?))`,
    id,
    ctx.user.id,
    ctx.user.id,
    ctx.user.email.toLowerCase(),
  ).first<{
    email: string;
    acceptedBy: string | null;
    inviterId: string | null;
  }>();
  if (!row)
    throw new ORPCError("FORBIDDEN", {
      message: "この招待からともだちを追加できません",
    });
  const sent = row.inviterId === ctx.user.id;
  const userId = sent ? row.acceptedBy : row.inviterId;
  if (userId && (await isBlocking(ctx, ctx.user.id, userId)))
    throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
  const person = userId
    ? await sql(
        ctx,
        `SELECT u.email,COALESCE(p.name,u.name) AS name,${profileImageSql} AS image FROM user u ${profilePersonJoins} WHERE u.id=?`,
        userId,
      ).first<{ email: string; name: string; image: string | null }>()
    : null;
  if (!sent && !person)
    throw new ORPCError("NOT_FOUND", {
      message: "招待したアカウントを確認できません",
    });
  const email = person?.email ?? row.email;
  const saved = await sql(
    ctx,
    "SELECT 1 FROM friends WHERE user_id=? AND (email=? OR (contact_user_id IS NOT NULL AND contact_user_id=?))",
    ctx.user.id,
    email.toLowerCase(),
    userId,
  ).first();
  return {
    source: { invitationId: id },
    email,
    name: person?.name ?? row.email,
    image: person?.image ?? null,
    userId: person ? userId : null,
    isFriend: Boolean(saved),
    resolved: Boolean(person),
  };
}
export async function addFriend(
  ctx: Context,
  input: FriendSource & { operationId: string },
) {
  let candidate: FriendCandidate & { userId: string | null };
  let guard: { query: string; values: unknown[] };
  if ("invitationId" in input) {
    candidate = await invitationFriend(ctx, input.invitationId);
    guard = {
      query:
        "EXISTS(SELECT 1 FROM invitations WHERE id=? AND (inviter_id=? OR (accepted_by=? AND lower(email)=?)))",
      values: [
        input.invitationId,
        ctx.user.id,
        ctx.user.id,
        ctx.user.email.toLowerCase(),
      ],
    };
  } else {
    await member(ctx, input.projectId);
    const person = await sql(
      ctx,
      `SELECT u.id AS userId,u.email,COALESCE(p.name,u.name) AS name,${profileImageSql} AS image FROM user u JOIN project_members m ON m.user_id=u.id ${profilePersonJoins} WHERE m.project_id=? AND u.id=?`,
      input.projectId,
      input.userId,
    ).first<{
      userId: string;
      email: string;
      name: string;
      image: string | null;
    }>();
    if (!person)
      throw new ORPCError("FORBIDDEN", {
        message: "このメンバーを追加できません",
      });
    if (await isBlocking(ctx, ctx.user.id, person.userId))
      throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
    candidate = {
      ...person,
      source: { projectId: input.projectId, userId: input.userId },
    };
    guard = {
      query:
        "EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?) AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)",
      values: [input.projectId, ctx.user.id, input.projectId, input.userId],
    };
  }
  // A pending invitation has no user id yet; refuse by address as well.
  if (
    !candidate.userId &&
    (await isBlockingEmail(ctx, ctx.user.id, candidate.email))
  )
    throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
  if (
    candidate.email.toLowerCase() === ctx.user.email.toLowerCase() ||
    candidate.userId === ctx.user.id
  )
    throw new ORPCError("BAD_REQUEST", { message: "自分自身は追加できません" });
  // The block check above runs before the batch; the guard repeats it so a
  // block that lands in between still keeps the person out.
  guard.query +=
    " AND ((SELECT COUNT(*) FROM friends WHERE user_id=?)<1000 OR EXISTS(SELECT 1 FROM friends WHERE user_id=? AND email=?)) AND NOT EXISTS(SELECT 1 FROM user_blocks b JOIN user u ON u.id=b.blocked_id WHERE b.blocker_id=? AND lower(u.email)=?)";
  guard.values.push(
    ctx.user.id,
    ctx.user.id,
    candidate.email.toLowerCase(),
    ctx.user.id,
    candidate.email.toLowerCase(),
  );
  const result = await atomic(
    ctx,
    "friend.add",
    input,
    guard,
    { added: true },
    [
      sql(
        ctx,
        // Owner/email is the stable business key, including retries with a fresh operation ID.
        `INSERT INTO friends(id,user_id,email,contact_user_id,created_at) VALUES(?,?,?,${"invitationId" in input ? "(SELECT CASE WHEN inviter_id=? THEN accepted_by ELSE inviter_id END FROM invitations WHERE id=?)" : "?"},?) ON CONFLICT(user_id,email) DO UPDATE SET contact_user_id=COALESCE(excluded.contact_user_id,friends.contact_user_id)`,
        crypto.randomUUID(),
        ctx.user.id,
        candidate.email.toLowerCase(),
        ...("invitationId" in input
          ? [ctx.user.id, input.invitationId]
          : [candidate.userId]),
        new Date().toISOString(),
      ),
    ],
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}
export async function removeFriend(
  ctx: Context,
  input: { id: string; operationId: string },
) {
  const result = await atomic(
    ctx,
    "friend.remove",
    input,
    {
      query: "EXISTS(SELECT 1 FROM friends WHERE id=? AND user_id=?)",
      values: [input.id, ctx.user.id],
    },
    { removed: true },
    [
      sql(
        ctx,
        "DELETE FROM friends WHERE id=? AND user_id=?",
        input.id,
        ctx.user.id,
      ),
    ],
    true,
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}
export async function invitationCandidates(
  ctx: Context,
  input: { cursor?: Cursor },
) {
  const records = await rows<{
    id: string;
    createdAt: string;
    email: string;
    name: string;
    image: string | null;
    isFriend: number;
    resolved: number;
  }>(
    ctx,
    `SELECT i.id,i.created_at AS createdAt,COALESCE(u.email,i.email) AS email,COALESCE(p.name,u.name,i.email) AS name,${profileImageSql} AS image,
    EXISTS(SELECT 1 FROM friends f WHERE f.user_id=? AND (f.email=lower(COALESCE(u.email,i.email)) OR f.contact_user_id=u.id)) AS isFriend,u.id IS NOT NULL AS resolved
    FROM invitations i LEFT JOIN user u ON u.id=CASE WHEN i.inviter_id=? THEN i.accepted_by ELSE i.inviter_id END ${profilePersonJoins}
    WHERE i.inviter_id IS NOT NULL AND (i.inviter_id=? OR (i.accepted_by=? AND lower(i.email)=?)) AND NOT EXISTS(SELECT 1 FROM user_blocks b JOIN user bu ON bu.id=b.blocked_id WHERE b.blocker_id=? AND (bu.id=u.id OR lower(bu.email)=lower(COALESCE(u.email,i.email)))) ${input.cursor ? "AND (i.created_at<? OR (i.created_at=? AND i.id<?))" : ""} ORDER BY i.created_at DESC,i.id DESC LIMIT 51`,
    ctx.user.id,
    ctx.user.id,
    ctx.user.id,
    ctx.user.id,
    ctx.user.email.toLowerCase(),
    ctx.user.id,
    ...(input.cursor
      ? [input.cursor.createdAt, input.cursor.createdAt, input.cursor.id]
      : []),
  );
  const items = records.slice(0, 50),
    last = items.at(-1);
  return {
    candidates: items.map((row) => ({
      source: { invitationId: row.id },
      email: row.email,
      name: row.name,
      image: row.image,
      isFriend: Boolean(row.isFriend),
      resolved: Boolean(row.resolved),
    })),
    nextCursor:
      records.length > 50 && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  };
}
export async function receivedInvitations(
  ctx: Context,
): Promise<{ invitations: ReceivedInvitation[] }> {
  const invitations = await rows<
    ReceivedInvitation & {
      inviterId: string | null;
      email: string | null;
      name: string | null;
      image: string | null;
    }
  >(
    ctx,
    `SELECT i.id,pj.name AS projectName,i.expires_at AS expiresAt,i.inviter_id AS inviterId,u.email,COALESCE(p.name,u.name) AS name,${profileImageSql} AS image FROM invitations i JOIN projects pj ON pj.id=i.project_id LEFT JOIN user u ON u.id=i.inviter_id ${profilePersonJoins} WHERE lower(i.email)=? AND i.accepted_by IS NULL AND i.revoked=0 AND i.expires_at>? AND NOT EXISTS(SELECT 1 FROM project_members WHERE project_id=i.project_id AND user_id=?) AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=i.inviter_id) ORDER BY i.created_at DESC,i.id DESC LIMIT 100`,
    ctx.user.email.toLowerCase(),
    new Date().toISOString(),
    ctx.user.id,
    ctx.user.id,
  );
  return {
    invitations: invitations.map((i) => ({
      id: i.id,
      projectName: i.projectName,
      expiresAt: i.expiresAt,
      inviter:
        i.inviterId && i.email
          ? {
              id: i.inviterId,
              source: { invitationId: i.id },
              email: i.email,
              name: i.name ?? i.email,
              image: i.image,
            }
          : null,
    })),
  };
}
