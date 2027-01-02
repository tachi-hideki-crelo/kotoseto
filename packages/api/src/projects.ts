import { ORPCError } from "@orpc/server";
import { signingSecret } from "@taskroom/auth";
import {
  DEFAULT_LAYOUT,
  type LayoutSave,
  layoutSchema,
  mergeLegacySummaryCards,
  normalizeSummaryCards,
  PLAN_LIMITS,
  type Project,
} from "@taskroom/shared";
import { emailBlocksUser } from "./blocks";
import type { Context } from "./context";
import { invitationFriend } from "./friends";
import { deliverInvitation } from "./invitation-mail";
import { planLimitSql, planLimitsEnabled, planSql } from "./plan";
import {
  atomic,
  digest,
  explainPlanLimit,
  member,
  notify,
  projectGuard,
  projectHost,
  projectHostGuard,
  projectHostSql,
  replayOperation,
  rows,
  sql,
} from "./services";

const memberCountSql =
  "(SELECT COUNT(*) FROM project_members WHERE project_id=?)";
// Waiting for an answer in the project (first bind) at a time (second bind).
const liveInvitationSql =
  "project_id=? AND revoked=0 AND accepted_by IS NULL AND expires_at>?";
const memberLimitSql = (ctx: Context) =>
  planLimitSql(ctx.env, "members", "(SELECT host_id FROM projects WHERE id=?)");

export async function createProject(
  ctx: Context,
  input: {
    workspaceId: string;
    name: string;
    description: string;
    color: string;
    emoji?: Project["emoji"];
    operationId: string;
  },
) {
  if (
    !(await sql(
      ctx,
      "SELECT 1 FROM workspace_members WHERE workspace_id=? AND user_id=?",
      input.workspaceId,
      ctx.user.id,
    ).first())
  )
    throw new ORPCError("FORBIDDEN");
  const room = {
    query: `(SELECT COUNT(*) FROM projects WHERE host_id=?) < ${planLimitSql(ctx.env, "projects", "?")}`,
    values: [ctx.user.id, ctx.user.id],
  };
  await explainPlanLimit(ctx, { kind: "project.create", input }, room, {
    kind: "projects",
    ownerId: ctx.user.id,
    message: () =>
      `ホストになれるプロジェクトは${PLAN_LIMITS.free.projects}つまでです`,
  });
  const id = crypto.randomUUID();
  const result = await atomic(
    ctx,
    "project.create",
    input,
    {
      query: `EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=? AND user_id=?) AND ${room.query}`,
      values: [input.workspaceId, ctx.user.id, ...room.values],
    },
    { id },
    [
      sql(
        ctx,
        planLimitsEnabled(ctx.env)
          ? `INSERT INTO projects(id,workspace_id,host_id,name,description,color,emoji,created_at,retention_tier) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,${planSql("?3")})`
          : "INSERT INTO projects(id,workspace_id,host_id,name,description,color,emoji,created_at) VALUES(?,?,?,?,?,?,?,?)",
        id,
        input.workspaceId,
        ctx.user.id,
        input.name,
        input.description,
        input.color,
        input.emoji ?? null,
        new Date().toISOString(),
      ),
      sql(
        ctx,
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,'admin')",
        id,
        ctx.user.id,
      ),
    ],
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}
export async function updateProject(
  ctx: Context,
  input: {
    id: string;
    name: string;
    description: string;
    color: string;
    emoji?: Project["emoji"];
    operationId: string;
  },
) {
  await projectHost(ctx, input.id);
  const result = await atomic(
    ctx,
    "project.update",
    input,
    projectHostGuard(ctx, input.id),
    { id: input.id },
    [
      sql(
        ctx,
        "UPDATE projects SET name=?,description=?,color=?,emoji=CASE WHEN ? THEN ? ELSE emoji END WHERE id=?",
        input.name,
        input.description,
        input.color,
        input.emoji !== undefined ? 1 : 0,
        input.emoji ?? null,
        input.id,
      ),
    ],
    true,
  );
  notify(ctx, input.id);
  return result;
}
// Links are looked up by the stored token hash, so links issued before a
// secret rotation keep working; only resending such an unsent mail is refused
// (deliverInvitation compares the hash), and the inviter invites again.
async function invitationToken(ctx: Context, id: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret(ctx.env)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`invitation:${id}`),
  );
  return `${id}.${Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
export async function createInvitation(
  ctx: Context,
  input: {
    projectId: string;
    email?: string;
    friendId?: string;
    operationId: string;
  },
) {
  await member(ctx, input.projectId, true);
  const friend = input.friendId
    ? await sql(
        ctx,
        "SELECT COALESCE(u.email,f.email) AS email FROM friends f LEFT JOIN user u ON u.id=f.contact_user_id WHERE f.id=? AND f.user_id=?",
        input.friendId,
        ctx.user.id,
      ).first<{ email: string }>()
    : null;
  if (input.friendId && !friend)
    throw new ORPCError("FORBIDDEN", {
      message: "ともだちを選び直してください",
    });
  const email = (friend?.email ?? input.email ?? "").trim().toLowerCase();
  if (!email || email === ctx.user.email.toLowerCase())
    throw new ORPCError("BAD_REQUEST", {
      message: "招待する相手のメールアドレスを入力してください",
    });
  const project = await sql(
    ctx,
    "SELECT name,host_id AS hostId FROM projects WHERE id=?",
    input.projectId,
  ).first<{ name: string; hostId: string | null }>();
  const guard = projectGuard(ctx, input.projectId, true);
  if (input.friendId) {
    guard.query +=
      " AND EXISTS(SELECT 1 FROM friends WHERE id=? AND user_id=?)";
    guard.values.push(input.friendId, ctx.user.id);
  }
  // Members plus unanswered invitations. An address that already has one takes
  // no extra seat, so it may be invited again even in a full project. One left
  // over after its addressee joined by another holds no seat either.
  const time = new Date().toISOString();
  const seat = {
    query: `(EXISTS(SELECT 1 FROM invitations WHERE ${liveInvitationSql} AND lower(email)=?) OR ${memberCountSql} + (SELECT COUNT(DISTINCT lower(email)) FROM invitations WHERE ${liveInvitationSql} AND NOT EXISTS(SELECT 1 FROM project_members m JOIN user u ON u.id=m.user_id WHERE m.project_id=invitations.project_id AND lower(u.email)=lower(invitations.email))) < ${memberLimitSql(ctx)})`,
    values: [
      input.projectId,
      time,
      email,
      input.projectId,
      input.projectId,
      time,
      input.projectId,
    ],
  };
  await explainPlanLimit(ctx, { kind: "invitation.create", input }, seat, {
    kind: "members",
    ownerId: project?.hostId ?? null,
    message: (plan) =>
      `このプロジェクトの人数は${PLAN_LIMITS[plan].members}人までです（返事待ちの招待も数えます）`,
  });
  guard.query += ` AND ${seat.query}`;
  guard.values.push(...seat.values);
  const id = crypto.randomUUID(),
    token = await invitationToken(ctx, id),
    now = new Date(),
    expires = new Date(now.getTime() + 7 * 86400000).toISOString();
  const result = await atomic(
    ctx,
    "invitation.create",
    input,
    guard,
    { id, expiresAt: expires },
    [
      sql(
        ctx,
        "INSERT INTO invitations(id,project_id,email,token_hash,expires_at,created_at,inviter_id,inviter_name,project_name,mail_status) VALUES(?,?,?,?,?,?,?,?,?,'pending')",
        id,
        input.projectId,
        email,
        await digest(token),
        expires,
        now.toISOString(),
        ctx.user.id,
        ctx.user.name,
        project?.name ?? "プロジェクト",
      ),
    ],
  );
  const url = `${ctx.env.APP_ORIGIN}/#invite=${await invitationToken(ctx, result.id)}`;
  // A recipient who blocked the sender gets no mail (deliverInvitation skips
  // only the send, keeping every limit and status change) and no live update.
  const blocked = await emailBlocksUser(ctx, email, ctx.user.id);
  const delivery = await deliverInvitation(ctx, result.id, url);
  const { userId: _, ...friendCandidate } = await invitationFriend(
    ctx,
    result.id,
  );
  if (!blocked) {
    const recipient = await sql(
      ctx,
      "SELECT id FROM user WHERE lower(email)=?",
      email,
    ).first<{ id: string }>();
    if (recipient) notify(ctx, `user:${recipient.id}`);
  }
  return {
    ...result,
    url,
    ...delivery,
    friendCandidate,
  };
}
export async function resendInvitation(ctx: Context, input: { id: string }) {
  return deliverInvitation(
    ctx,
    input.id,
    `${ctx.env.APP_ORIGIN}/#invite=${await invitationToken(ctx, input.id)}`,
  );
}
export async function acceptReceivedInvitation(
  ctx: Context,
  input: { id: string; operationId: string },
) {
  return acceptInvitationRecord(ctx, input);
}
export async function acceptInvitation(
  ctx: Context,
  input: { token: string; operationId: string },
) {
  return acceptInvitationRecord(ctx, input);
}
async function acceptInvitationRecord(
  ctx: Context,
  input:
    | { token: string; operationId: string }
    | { id: string; operationId: string },
) {
  const invite = await sql(
    ctx,
    `SELECT i.id,i.project_id AS projectId,i.email,i.expires_at AS expiresAt,i.accepted_by AS acceptedBy,i.revoked,i.mail_status AS mailStatus,p.workspace_id AS workspaceId,p.host_id AS hostId FROM invitations i JOIN projects p ON p.id=i.project_id WHERE ${"token" in input ? "i.token_hash=?" : "i.id=?"}`,
    "token" in input ? await digest(input.token) : input.id,
  ).first<{
    id: string;
    projectId: string;
    email: string;
    expiresAt: string;
    acceptedBy: string | null;
    revoked: number;
    mailStatus: string;
    workspaceId: string;
    hostId: string | null;
  }>();
  const byId = "id" in input;
  // Invitations from before 0015 record the host rather than the real creator
  // as inviter_id, so a departing creator cannot be matched to revoke them;
  // their links stay bound to the invited address.
  const emailBound = byId || invite?.mailStatus === "legacy";
  if (
    !invite ||
    invite.revoked ||
    invite.expiresAt <= new Date().toISOString() ||
    (emailBound && invite.email.toLowerCase() !== ctx.user.email.toLowerCase())
  )
    throw new ORPCError("FORBIDDEN", {
      message: emailBound
        ? "この招待は期限切れか、ログイン中のメールアドレス宛てではありません。"
        : "招待リンクが期限切れか、すでに使われています。",
    });
  // Link holders may have any email (e.g. a hidden Apple relay address), so the
  // link is not consumed when the opener already belongs to the project (by-id
  // acceptance keeps consuming). This
  // also covers the inviter, who is the project host.
  if (
    !byId &&
    (await sql(
      ctx,
      "SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
      invite.projectId,
      ctx.user.id,
    ).first())
  )
    return invitationResult(ctx, invite.id, invite.projectId);
  if (invite.acceptedBy) {
    // A used link must say so, not that the project is inaccessible.
    if (!byId)
      throw new ORPCError("FORBIDDEN", {
        message: "招待リンクが期限切れか、すでに使われています。",
      });
    await member(ctx, invite.projectId);
    return invitationResult(ctx, invite.id, invite.projectId);
  }
  // Someone already in the project takes no new seat.
  const seat = {
    query: `(EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?) OR ${memberCountSql} < ${memberLimitSql(ctx)})`,
    values: [invite.projectId, ctx.user.id, invite.projectId, invite.projectId],
  };
  await explainPlanLimit(ctx, { kind: "invitation.accept", input }, seat, {
    kind: "members",
    ownerId: invite.hostId,
    message: () =>
      "このプロジェクトは人数の上限に達しています。ホストに確認してください",
  });
  const usable = emailBound
    ? "EXISTS(SELECT 1 FROM invitations WHERE id=? AND revoked=0 AND accepted_by IS NULL AND expires_at>? AND lower(email)=?)"
    : "EXISTS(SELECT 1 FROM invitations WHERE id=? AND revoked=0 AND accepted_by IS NULL AND expires_at>?)";
  const result = await atomic(
    ctx,
    "invitation.accept",
    input,
    {
      query: `${usable} AND ${seat.query}`,
      values: [
        invite.id,
        new Date().toISOString(),
        ...(emailBound ? [ctx.user.email.toLowerCase()] : []),
        ...seat.values,
      ],
    },
    { projectId: invite.projectId },
    [
      sql(
        ctx,
        "UPDATE invitations SET accepted_by=? WHERE id=? AND accepted_by IS NULL",
        ctx.user.id,
        invite.id,
      ),
      sql(
        ctx,
        "INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) VALUES(?,?)",
        invite.workspaceId,
        ctx.user.id,
      ),
      sql(
        ctx,
        "INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES(?,?,'member')",
        invite.projectId,
        ctx.user.id,
      ),
      sql(
        ctx,
        "UPDATE friends SET contact_user_id=? WHERE email=? AND ?=? AND contact_user_id IS NULL AND user_id!=? AND user_id IN (SELECT inviter_id FROM invitations WHERE id=?)",
        ctx.user.id,
        invite.email.toLowerCase(),
        ctx.user.email.toLowerCase(),
        invite.email.toLowerCase(),
        ctx.user.id,
        invite.id,
      ),
    ],
    true,
  );
  notify(ctx, invite.projectId);
  notify(ctx, `user:${ctx.user.id}`);
  const sender = await sql(
    ctx,
    "SELECT inviter_id AS id FROM invitations WHERE id=?",
    invite.id,
  ).first<{ id: string | null }>();
  if (sender?.id) notify(ctx, `user:${sender.id}`);
  return invitationResult(ctx, invite.id, result.projectId);
}
async function invitationResult(ctx: Context, id: string, projectId: string) {
  const row = await sql(
    ctx,
    "SELECT inviter_id AS inviterId,accepted_by AS acceptedBy,lower(email)=? AS emailMatches,EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=invitations.inviter_id) AS blocked FROM invitations WHERE id=?",
    ctx.user.email.toLowerCase(),
    ctx.user.id,
    id,
  ).first<{
    inviterId: string | null;
    acceptedBy: string | null;
    emailMatches: number;
    blocked: number;
  }>();
  // Only the account that consumed an invitation sent to its own email can
  // add the inviter as a friend (see invitationFriend). Link holders with a
  // different email, and members who merely opened the link, get no prompt.
  // A blocked inviter is never offered either.
  const canAddFriend =
    row?.inviterId &&
    row.inviterId !== ctx.user.id &&
    row.acceptedBy === ctx.user.id &&
    row.emailMatches &&
    !row.blocked;
  return {
    projectId,
    friendCandidate: canAddFriend
      ? await invitationFriend(ctx, id).then(
          ({ userId: _, ...candidate }) => candidate,
        )
      : null,
  };
}
export async function removeMember(
  ctx: Context,
  input: { projectId: string; userId: string; operationId: string },
) {
  const prior = await replayOperation<{ removed: boolean }>(
    ctx,
    "member.remove",
    input,
  );
  if (prior) return prior;
  await projectHost(ctx, input.projectId);
  if (ctx.user.id === input.userId)
    throw new ORPCError("BAD_REQUEST", {
      message: "ホスト自身を追放することはできません",
    });
  if (
    !(await sql(
      ctx,
      "SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
      input.projectId,
      input.userId,
    ).first())
  )
    throw new ORPCError("NOT_FOUND", {
      message: "このメンバーはすでにプロジェクトから離れています",
    });
  const guard = projectHostGuard(ctx, input.projectId);
  guard.query +=
    " AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)";
  guard.values.push(input.projectId, input.userId);
  const result = await atomic(
    ctx,
    "member.remove",
    input,
    guard,
    { removed: true },
    departureStatements(ctx, [input.projectId], input.userId),
    true,
  );
  notify(ctx, input.projectId);
  notify(ctx, `user:${input.userId}`);
  return result;
}
// The host check plus "the target is still a member", evaluated inside the
// batch so a target who left after the pre-check turns the guard to 0.
export function transferGuard(
  ctx: Context,
  projectId: string,
  toUserId: string,
) {
  const guard = projectHostGuard(ctx, projectId);
  guard.query +=
    " AND EXISTS(SELECT 1 FROM project_members WHERE project_id=? AND user_id=?)";
  guard.values.push(projectId, toUserId);
  return guard;
}
// The previous host is ctx.user, shown as fromName (the display name, or the
// anonymized name during account deletion); the bind-variable count is constant so the
// caller may use this once per project in one batch (operationId must then be
// unique per project, as it becomes the notification's event_key).
export function transferStatements(
  ctx: Context,
  projectId: string,
  toUserId: string,
  operationId: string,
  fromName: string,
) {
  // The new host was not mailed about a grace period yet. With either host on
  // Plus the project has the long retention, also when no nightly cleanup gets
  // to record that: the next one then starts a full grace period if needed.
  const kept = planLimitsEnabled(ctx.env)
    ? `CASE WHEN 'plus' IN ((${planSql("projects.host_id")}),(${planSql("?1")})) THEN`
    : null;
  return [
    sql(
      ctx,
      `UPDATE projects SET host_id=?1,retention_mail=NULL,retention_mail_failed_at=NULL${
        kept
          ? `,retention_tier=${kept} 'plus' ELSE retention_tier END,retention_grace_until=${kept} NULL ELSE retention_grace_until END,retention_warned_at=${kept} NULL ELSE retention_warned_at END`
          : ""
      } WHERE id=?2`,
      toUserId,
      projectId,
    ),
    sql(
      ctx,
      "UPDATE project_members SET role='admin' WHERE project_id=? AND user_id=?",
      projectId,
      toUserId,
    ),
    sql(
      ctx,
      "INSERT INTO notifications(id,user_id,project_id,kind,title,event_key,created_at,actor_id) SELECT ?,?,p.id,'host',?||'さんから、プロジェクト「'||p.name||'」のホストを引き継ぎました','host:'||?,?,? FROM projects p WHERE p.id=? AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=?)",
      crypto.randomUUID(),
      toUserId,
      fromName,
      operationId,
      new Date().toISOString(),
      ctx.user.id,
      projectId,
      toUserId,
      ctx.user.id,
    ),
  ];
}
export async function transferHost(
  ctx: Context,
  input: { projectId: string; userId: string; operationId: string },
) {
  const prior = await replayOperation<{ projectId: string; hostId: string }>(
    ctx,
    "project.transferHost",
    input,
  );
  if (prior) return prior;
  await projectHost(ctx, input.projectId);
  if (ctx.user.id === input.userId)
    throw new ORPCError("BAD_REQUEST", {
      message: "自分自身にはホストを譲れません",
    });
  if (
    !(await sql(
      ctx,
      "SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
      input.projectId,
      input.userId,
    ).first())
  )
    throw new ORPCError("NOT_FOUND", {
      message: "このメンバーはすでにプロジェクトから離れています",
    });
  const result = await atomic(
    ctx,
    "project.transferHost",
    input,
    transferGuard(ctx, input.projectId, input.userId),
    { projectId: input.projectId, hostId: input.userId },
    transferStatements(
      ctx,
      input.projectId,
      input.userId,
      input.operationId,
      ctx.user.name,
    ),
  );
  notify(ctx, input.projectId);
  notify(ctx, `user:${input.userId}`);
  return result;
}
// Both lists are bound as a single JSON array so the bind-variable count stays
// constant however many projects are passed (D1 allows 100 per statement).
// The first statement must stay the project_members DELETE: removeMember and
// leaveProject read its changes() through atomic(..., true).
export function departureStatements(
  ctx: Context,
  projectIds: string[],
  userId: string,
) {
  const now = new Date().toISOString();
  const ids = JSON.stringify(projectIds);
  return [
    sql(
      ctx,
      "DELETE FROM project_members WHERE project_id IN (SELECT value FROM json_each(?)) AND user_id=?",
      ids,
      userId,
    ),
    sql(
      ctx,
      "UPDATE tasks SET assignee_id=NULL,version=version+1,updated_at=? WHERE project_id IN (SELECT value FROM json_each(?)) AND assignee_id=?",
      now,
      ids,
      userId,
    ),
    sql(
      ctx,
      "DELETE FROM notifications WHERE project_id IN (SELECT value FROM json_each(?)) AND user_id=?",
      ids,
      userId,
    ),
    sql(
      ctx,
      "UPDATE invitations SET revoked=1 WHERE project_id IN (SELECT value FROM json_each(?)) AND lower(email)=(SELECT lower(email) FROM user WHERE id=?)",
      ids,
      userId,
    ),
    // Links are not bound to an address, so a departing inviter could
    // otherwise rejoin through a pending link they created.
    sql(
      ctx,
      "UPDATE invitations SET revoked=1 WHERE project_id IN (SELECT value FROM json_each(?)) AND inviter_id=? AND accepted_by IS NULL",
      ids,
      userId,
    ),
    sql(
      ctx,
      "UPDATE recurring_tasks SET active=CASE WHEN creator_id=? THEN 0 ELSE active END,template_json=CASE WHEN json_extract(template_json,'$.assigneeId')=? THEN json_set(template_json,'$.assigneeId',NULL) ELSE template_json END,version=version+1,updated_at=? WHERE project_id IN (SELECT value FROM json_each(?)) AND ((creator_id=? AND active=1) OR json_extract(template_json,'$.assigneeId')=?)",
      userId,
      userId,
      now,
      ids,
      userId,
      userId,
    ),
  ];
}
export async function leaveProject(
  ctx: Context,
  input: { projectId: string; operationId: string },
) {
  const prior = await replayOperation<{ left: boolean }>(
    ctx,
    "project.leave",
    input,
  );
  if (prior) return prior;
  await member(ctx, input.projectId);
  const project = await sql(
    ctx,
    `SELECT ${projectHostSql} AS hostId FROM projects p WHERE p.id=?`,
    input.projectId,
  ).first<{ hostId: string | null }>();
  if (!project?.hostId || project.hostId === ctx.user.id)
    throw new ORPCError("BAD_REQUEST", {
      message:
        "ホストは退出できません。プロジェクトを終了する場合は削除してください",
    });
  const guard = projectGuard(ctx, input.projectId);
  guard.query += ` AND EXISTS(SELECT 1 FROM projects p WHERE p.id=? AND ${projectHostSql}!=?)`;
  guard.values.push(input.projectId, ctx.user.id);
  const result = await atomic(
    ctx,
    "project.leave",
    input,
    guard,
    { left: true },
    departureStatements(ctx, [input.projectId], ctx.user.id),
    true,
  );
  notify(ctx, input.projectId);
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}
// Every statement binds the project list as one JSON array, so the
// bind-variable count is constant however many projects are deleted at once.
export function projectDeletionStatements(
  ctx: Context,
  projectIds: string[],
  now: string,
) {
  const ids = JSON.stringify(projectIds);
  return [
    sql(
      ctx,
      "INSERT INTO file_deletions(object_key,created_at,size) SELECT object_key,?,size FROM attachments WHERE project_id IN (SELECT value FROM json_each(?)) ON CONFLICT(object_key) DO NOTHING",
      now,
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM attachment_links WHERE attachment_id IN (SELECT id FROM attachments WHERE project_id IN (SELECT value FROM json_each(?))) OR (target_type='task' AND target_id IN (SELECT id FROM tasks WHERE project_id IN (SELECT value FROM json_each(?)))) OR (target_type='message' AND target_id IN (SELECT id FROM messages WHERE project_id IN (SELECT value FROM json_each(?))))",
      ids,
      ids,
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM notifications WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "UPDATE widget_slots SET project_id=NULL,updated_at=? WHERE project_id IN (SELECT value FROM json_each(?))",
      now,
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM tasks WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM messages WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM recurring_tasks WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM attachments WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM invitations WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM project_members WHERE project_id IN (SELECT value FROM json_each(?))",
      ids,
    ),
    sql(
      ctx,
      "DELETE FROM projects WHERE id IN (SELECT value FROM json_each(?))",
      ids,
    ),
  ];
}
export async function deleteProject(
  ctx: Context,
  input: { id: string; operationId: string },
) {
  const prior = await replayOperation<{ id: string; deleted: boolean }>(
    ctx,
    "project.delete",
    input,
  );
  if (prior) return prior;
  await projectHost(ctx, input.id);
  const recipients = await rows<{ userId: string }>(
    ctx,
    "SELECT user_id AS userId FROM project_members WHERE project_id=?",
    input.id,
  );
  const now = new Date().toISOString();
  const result = await atomic(
    ctx,
    "project.delete",
    input,
    projectHostGuard(ctx, input.id),
    { id: input.id, deleted: true },
    projectDeletionStatements(ctx, [input.id], now),
  );
  notify(ctx, input.id);
  for (const recipient of recipients) notify(ctx, `user:${recipient.userId}`);
  return result;
}
export async function saveLayout(
  ctx: Context,
  input: {
    workspaceId: string;
    layout: LayoutSave;
    platform?: "web" | "mobile";
    summaryCardsVersion?: 2;
    version: number;
    operationId: string;
  },
) {
  const table =
    input.platform === "mobile" ? "mobile_page_layouts" : "page_layouts";
  let layout = input.layout;
  if (
    input.summaryCardsVersion !== 2 ||
    layout.summaryCards === undefined ||
    layout.completedTaskVisibility === undefined ||
    layout.views.some(
      (view) =>
        view.projectIds === undefined ||
        view.statuses === undefined ||
        view.assignees === undefined ||
        view.priorities === undefined ||
        view.periods === undefined ||
        view.categoryIds === undefined,
    )
  ) {
    const stored = await sql(
      ctx,
      `SELECT data FROM ${table} WHERE user_id=? AND workspace_id=?`,
      ctx.user.id,
      input.workspaceId,
    ).first<{ data: string }>();
    const previous = stored
      ? layoutSchema.parse(JSON.parse(stored.data))
      : DEFAULT_LAYOUT;
    layout = {
      ...layout,
      views: layout.views.map((view) => {
        const prior = previous.views.find((item) => item.id === view.id);
        if (!prior) return view;
        // Older clients may omit the new arrays when saving another preference.
        // Retain them only when that client's corresponding filter is unchanged.
        return {
          ...view,
          projectIds:
            view.projectIds ??
            (view.projectId === prior.projectId ? prior.projectIds : undefined),
          statuses:
            view.statuses ??
            (view.status === prior.status ? prior.statuses : undefined),
          assignees:
            view.assignees ??
            (view.assignee === prior.assignee ? prior.assignees : undefined),
          priorities:
            view.priorities ??
            (view.priority === prior.priority ? prior.priorities : undefined),
          periods:
            view.periods ??
            (view.period === prior.period ? prior.periods : undefined),
          categoryIds: view.categoryIds ?? prior.categoryIds,
        };
      }),
      summaryCards:
        layout.summaryCards === undefined
          ? previous.summaryCards
          : input.summaryCardsVersion === 2
            ? normalizeSummaryCards(layout.summaryCards)
            : mergeLegacySummaryCards(
                layout.summaryCards,
                previous.summaryCards,
              ),
      completedTaskVisibility:
        layout.completedTaskVisibility ?? previous.completedTaskVisibility,
    };
  }
  layout = {
    ...layout,
    summaryCards: normalizeSummaryCards(
      layout.summaryCards ?? DEFAULT_LAYOUT.summaryCards,
    ),
  };
  // A layout already over the limit can still be saved, but not grown.
  const room = {
    query: `(?<=${planLimitSql(ctx.env, "views", "?")} OR ?<=COALESCE((SELECT json_array_length(data,'$.views') FROM ${table} WHERE user_id=? AND workspace_id=?),0))`,
    values: [
      layout.views.length,
      ctx.user.id,
      layout.views.length,
      ctx.user.id,
      input.workspaceId,
    ],
  };
  await explainPlanLimit(ctx, { kind: "layout.save", input }, room, {
    kind: "views",
    ownerId: ctx.user.id,
    message: () => `ビューは${PLAN_LIMITS.free.views}件までです`,
  });
  const result = await atomic(
    ctx,
    "layout.save",
    input,
    {
      query: `EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=? AND user_id=?) AND ${room.query}`,
      values: [input.workspaceId, ctx.user.id, ...room.values],
    },
    { version: input.version + 1 },
    [
      sql(
        ctx,
        `INSERT INTO ${table}(user_id,workspace_id,data,version) SELECT ?,?,?,1 WHERE ?=0 OR EXISTS(SELECT 1 FROM ${table} WHERE user_id=? AND workspace_id=?) ON CONFLICT(user_id,workspace_id) DO UPDATE SET data=excluded.data,version=${table}.version+1 WHERE ${table}.version=?`,
        ctx.user.id,
        input.workspaceId,
        JSON.stringify(layout),
        input.version,
        ctx.user.id,
        input.workspaceId,
        input.version,
      ),
    ],
    true,
  );
  notify(ctx, `user:${ctx.user.id}`);
  return result;
}
