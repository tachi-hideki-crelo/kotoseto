import { ORPCError } from "@orpc/server";
import { deliverEmail, emailReady, reserveMail } from "@taskroom/auth/email";
import { APIError } from "better-auth/api";
import { emailBlocksUser } from "./blocks";
import type { Context } from "./context";
import { digest, member, sql } from "./services";

export async function deliverInvitation(ctx: Context, id: string, url: string) {
  const invitation = await sql(
    ctx,
    "SELECT project_id AS projectId,email,token_hash AS tokenHash,inviter_name AS inviterName,project_name AS projectName,mail_status AS status,created_at AS createdAt,accepted_by AS acceptedBy,revoked,expires_at AS expiresAt FROM invitations WHERE id=? AND inviter_id=?",
    id,
    ctx.user.id,
  ).first<{
    projectId: string;
    email: string;
    tokenHash: string;
    inviterName: string;
    projectName: string;
    status: string;
    createdAt: string;
    acceptedBy: string | null;
    revoked: number;
    expiresAt: string;
  }>();
  if (!invitation) throw new ORPCError("FORBIDDEN");
  await member(ctx, invitation.projectId, true);
  const now = new Date();
  if (
    invitation.acceptedBy ||
    invitation.revoked ||
    invitation.expiresAt <= now.toISOString() ||
    invitation.status === "legacy" ||
    (invitation.status !== "sent" &&
      now.getTime() - Date.parse(invitation.createdAt) >= 86400000) ||
    (await digest(new URL(url).hash.slice("#invite=".length))) !==
      invitation.tokenHash
  )
    return {
      mailStatus: "failed" as const,
      mailRetryable: false,
      mailError:
        "この招待メールは再送できません。必要な場合は新しく招待してください。",
    };
  if (ctx.local && !emailReady(ctx.env))
    return {
      mailStatus: "preview" as const,
      mailError: null,
      mailRetryable: false,
    };
  if (invitation.status === "sent")
    return {
      mailStatus: "sent" as const,
      mailError: null,
      mailRetryable: false,
    };
  if (!emailReady(ctx.env))
    return {
      mailStatus: "failed" as const,
      mailRetryable: true,
      mailError: "招待メールの送信設定が準備中です。",
    };
  const claim = await sql(
    ctx,
    `UPDATE invitations SET mail_status='sending',mail_attempted_at=? WHERE id=? AND inviter_id=? AND mail_status IN ('pending','sending','failed') AND (mail_attempted_at IS NULL OR mail_attempted_at<=?) AND revoked=0 AND accepted_by IS NULL AND EXISTS(SELECT 1 FROM project_members WHERE project_id=invitations.project_id AND user_id=? AND role='admin') RETURNING id`,
    now.toISOString(),
    id,
    ctx.user.id,
    new Date(now.getTime() - 60000).toISOString(),
    ctx.user.id,
  ).first();
  if (!claim)
    return {
      mailStatus:
        invitation.status === "sending"
          ? ("sending" as const)
          : ("failed" as const),
      mailRetryable: true,
      mailError:
        "招待メールの送信中、または再送の待ち時間です。1分後に確認してください。",
    };
  try {
    // User-based caps supplement IP and recipient limits; no paid quota expansion.
    for (const [period, window, max] of [
      ["hour", 3600000, 10],
      ["day", 86400000, 30],
    ] as const) {
      const row = await sql(
        ctx,
        "INSERT INTO request_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count",
        `invitation:sender:${ctx.user.id}:${period}:${Math.floor(now.getTime() / window)}`,
        now.getTime() + window * 2,
      ).first<{ count: number }>();
      if (!row || row.count > max)
        throw new ORPCError("TOO_MANY_REQUESTS", {
          message:
            "招待メールの送信回数が上限に達しました。時間をおいて再試行してください。",
        });
    }
    // A recipient who blocked the sender gets no mail, but every check, cap and
    // status update above and below runs exactly as for any other address, so
    // the sender cannot tell the difference from the result. The recipient
    // limits are counted apart, so the sender cannot use up the slots the
    // recipient's own login codes need.
    const suppressed = await emailBlocksUser(
      ctx,
      invitation.email,
      ctx.user.id,
    );
    await reserveMail(ctx.env, invitation.email, now.getTime(), "invitation", {
      suppressed,
    });
    if (!suppressed)
      await deliverEmail(ctx.env, {
        email: invitation.email,
        id: `invitation-${id}`,
        subject: "コトセトのプロジェクトへの招待",
        text: `${invitation.inviterName}さんから、コトセトの「${invitation.projectName}」に招待されました。\n\n次のリンクを開いてログインまたは登録すると参加できます。\n${url}\n\nリンクは、最初に開いてログインした1人が1回だけ使えます。有効期限は7日間です。心当たりがない場合は、このメールを破棄してください。`,
      });
    await sql(
      ctx,
      "UPDATE invitations SET mail_status='sent' WHERE id=? AND inviter_id=?",
      id,
      ctx.user.id,
    ).run();
    return {
      mailStatus: "sent" as const,
      mailError: null,
      mailRetryable: false,
    };
  } catch (cause) {
    await sql(
      ctx,
      "UPDATE invitations SET mail_status='failed' WHERE id=? AND inviter_id=? AND mail_status='sending'",
      id,
      ctx.user.id,
    ).run();
    console.warn(
      JSON.stringify({
        event: "invitation_email_failed",
        category:
          cause instanceof ORPCError || cause instanceof APIError
            ? "delivery_or_limit"
            : "storage_or_transport",
      }),
    );
    return {
      mailStatus: "failed" as const,
      mailRetryable: true,
      mailError:
        (cause instanceof ORPCError && cause.code === "TOO_MANY_REQUESTS") ||
        (cause instanceof APIError && cause.status === "TOO_MANY_REQUESTS")
          ? "メールの送信回数が上限に達しました。時間をおいて再試行してください。招待リンクからも参加できます。"
          : "招待メールを送信できませんでした。1分後に再試行してください。招待リンクからも参加できます。",
    };
  }
}
