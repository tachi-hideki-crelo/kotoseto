import { ORPCError } from "@orpc/server";
import { deliverEmail, emailReady, reserveMail } from "@taskroom/auth/email";
import { REPORT_REASON_LABELS, type ReportReason } from "@taskroom/shared";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { blockStatements, relatedPerson } from "./blocks";
import type { Context } from "./context";
import { profilePersonJoins } from "./profile";
import { atomic, notify, replayOperation, sql } from "./services";

const NOT_FOUND = "見つかりません";
const DAILY_LIMIT = 20;

export type ReportInput = {
  targetUserId: string;
  messageId?: string;
  reason: ReportReason;
  note: string;
  block: boolean;
  operationId: string;
};
type Snapshot = {
  body: string | null;
  attachments: string[];
  targetName: string;
  projectName: string | null;
};

async function personName(ctx: Context, userId: string) {
  const row = await sql(
    ctx,
    `SELECT COALESCE(p.name,u.name) AS name FROM user u ${profilePersonJoins} WHERE u.id=?`,
    userId,
  ).first<{ name: string }>();
  return row?.name ?? null;
}

// The server builds the record from what is stored now; nothing the client
// sends except the ids is trusted. Anything the reporter cannot see, or has no
// reason to report (a deleted post included), is "not found" so a guess
// reveals nothing.
async function resolveTarget(ctx: Context, input: ReportInput) {
  if (input.messageId === undefined) {
    if (input.targetUserId === ctx.user.id)
      throw new ORPCError("BAD_REQUEST", { message: "自分は通報できません" });
    const related = relatedPerson(
      ctx.user.id,
      input.targetUserId,
      ctx.user.email,
    );
    const [name, allowed] = await Promise.all([
      personName(ctx, input.targetUserId),
      sql(
        ctx,
        `SELECT 1 AS ok WHERE ${related.sql}`,
        ...related.values,
      ).first(),
    ]);
    if (!allowed || name === null)
      throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
    return {
      targetId: input.targetUserId,
      messageId: null,
      projectId: null,
      snapshot: {
        body: null,
        attachments: [],
        targetName: name,
        projectName: null,
      } satisfies Snapshot,
    };
  }
  const message = await sql(
    ctx,
    `SELECT m.project_id AS projectId,m.author_id AS authorId,m.body,p.name AS projectName
    FROM messages m JOIN projects p ON p.id=m.project_id
    JOIN project_members pm ON pm.project_id=m.project_id AND pm.user_id=?
    WHERE m.id=? AND m.deleted_at IS NULL`,
    ctx.user.id,
    input.messageId,
  ).first<{
    projectId: string;
    authorId: string;
    body: string;
    projectName: string;
  }>();
  if (!message) throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
  if (message.authorId === ctx.user.id)
    throw new ORPCError("BAD_REQUEST", { message: "自分は通報できません" });
  const name = await personName(ctx, message.authorId);
  if (name === null) throw new ORPCError("NOT_FOUND", { message: NOT_FOUND });
  const attachments = (
    await sql(
      ctx,
      `SELECT a.name FROM attachment_links l JOIN attachments a ON a.id=l.attachment_id
      WHERE l.target_type='message' AND l.target_id=? ORDER BY a.created_at,a.id`,
      input.messageId,
    ).all<{ name: string }>()
  ).results.map((row) => row.name);
  return {
    // The reported person is always the author, whatever the client sent.
    targetId: message.authorId,
    messageId: input.messageId,
    projectId: message.projectId,
    snapshot: {
      body: message.body,
      attachments,
      targetName: name,
      projectName: message.projectName,
    } satisfies Snapshot,
  };
}

// What users typed (the note, the post, names) goes into the mail on one line:
// line breaks, tabs and other control or direction characters are shown as
// escapes, so a reporter cannot fake the id or command lines below.
function oneLine(text: string): string {
  return text.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
    /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (char) =>
      char === "\n"
        ? "\\n"
        : char === "\r"
          ? "\\r"
          : char === "\t"
            ? "\\t"
            : `\\u{${char.codePointAt(0)?.toString(16).padStart(4, "0")}}`,
  );
}

function mailText(
  id: string,
  input: ReportInput,
  target: Awaited<ReturnType<typeof resolveTarget>>,
  reporterId: string,
) {
  const { snapshot } = target;
  return [
    `通報ID: ${id}`,
    `理由: ${REPORT_REASON_LABELS[input.reason]}`,
    `詳しい内容: ${input.note ? oneLine(input.note) : "（なし）"}`,
    "",
    `通報された人: ${oneLine(snapshot.targetName)}`,
    `プロジェクト: ${snapshot.projectName === null ? "（なし）" : oneLine(snapshot.projectName)}`,
    `投稿の本文: ${snapshot.body === null ? "（投稿なし）" : oneLine(snapshot.body)}`,
    `添付: ${snapshot.attachments.length ? snapshot.attachments.map(oneLine).join("、") : "（なし）"}`,
    "",
    `reporter_id: ${reporterId}`,
    `target_user_id: ${target.targetId}`,
    `message_id: ${target.messageId ?? "-"}`,
    `project_id: ${target.projectId ?? "-"}`,
    "",
    "対応のコマンドの例:",
    `bun run moderation show ${id}`,
  ].join("\n");
}

// Runs after the report is stored and never rejects: a report must not be
// lost, or reported as failed, because the notice could not be sent. Logs carry
// the report id only.
async function mailOperator(
  ctx: Context,
  id: string,
  text: string,
  reason: ReportReason,
) {
  const to = ctx.env.REPORT_MAIL_TO;
  try {
    if (!to || !z.email().safeParse(to).success || !emailReady(ctx.env)) {
      console.warn(
        JSON.stringify({ event: "report_mail_skipped", reportId: id }),
      );
      return;
    }
    try {
      await reserveMail(ctx.env, to, Date.now(), "report", {
        perRecipient: false,
      });
    } catch (cause) {
      if (!(cause instanceof APIError)) throw cause;
      console.warn(
        JSON.stringify({ event: "report_mail_skipped", reportId: id }),
      );
      return;
    }
    await deliverEmail(ctx.env, {
      email: to,
      id: `report:${id}`,
      subject: `【コトセト】通報 ${REPORT_REASON_LABELS[reason]}`,
      text,
    });
  } catch {
    console.warn(JSON.stringify({ event: "report_mail_failed", reportId: id }));
  }
}

export async function createReport(
  ctx: Context,
  input: ReportInput,
  retried = false,
): Promise<{ id: string }> {
  const prior = await replayOperation<{ id: string }>(
    ctx,
    "report.create",
    input,
  );
  if (prior) return prior;
  const target = await resolveTarget(ctx, input);
  // The same open report (same post, or same person without a post) is not
  // filed twice.
  const sameTarget =
    target.messageId === null
      ? {
          sql: "message_id IS NULL AND target_user_id=?",
          value: target.targetId,
        }
      : { sql: "message_id=?", value: target.messageId };
  const open = await sql(
    ctx,
    `SELECT id FROM reports WHERE reporter_id=? AND status='open' AND ${sameTarget.sql} ORDER BY created_at LIMIT 1`,
    ctx.user.id,
    sameTarget.value,
  ).first<{ id: string }>();
  if (open) {
    // A resubmission may still ask for the block the first one did not.
    const result = await atomic(
      ctx,
      "report.create",
      input,
      { query: "SELECT 1", values: [] },
      { id: open.id },
      input.block ? blockStatements(ctx, target.targetId) : [],
    );
    if (input.block) notify(ctx, `user:${ctx.user.id}`);
    return result;
  }
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const recent = await sql(
    ctx,
    "SELECT COUNT(*) AS count FROM reports WHERE reporter_id=? AND created_at>?",
    ctx.user.id,
    since,
  ).first<{ count: number }>();
  if ((recent?.count ?? 0) >= DAILY_LIMIT)
    throw new ORPCError("TOO_MANY_REQUESTS", {
      message: "通報の数が上限に達しました。時間をおいてください。",
    });
  const id = crypto.randomUUID();
  const result = await atomic(
    ctx,
    "report.create",
    input,
    // Re-checks the limit and duplicate inside the batch so two requests at
    // once cannot both pass.
    {
      query: `SELECT CASE WHEN (SELECT COUNT(*) FROM reports WHERE reporter_id=? AND created_at>?)<? AND NOT EXISTS(SELECT 1 FROM reports WHERE reporter_id=? AND status='open' AND ${sameTarget.sql}) THEN 1 ELSE 0 END`,
      values: [ctx.user.id, since, DAILY_LIMIT, ctx.user.id, sameTarget.value],
    },
    { id },
    [
      sql(
        ctx,
        "INSERT INTO reports(id,reporter_id,target_user_id,message_id,project_id,reason,note,snapshot,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        id,
        ctx.user.id,
        target.targetId,
        target.messageId,
        target.projectId,
        input.reason,
        input.note,
        JSON.stringify(target.snapshot),
        new Date().toISOString(),
      ),
      ...(input.block ? blockStatements(ctx, target.targetId) : []),
    ],
  ).catch((cause) => {
    // Another report won the race for the guard (the last slot of the day, or
    // the same target). Run once more: the checks above now see that report
    // and answer with the limit, or with the open report's id.
    if (!retried && cause instanceof ORPCError && cause.code === "CONFLICT")
      return createReport(ctx, input, true).then((again) => ({
        ...again,
        retried: true as const,
      }));
    throw cause;
  });
  if ("retried" in result) return { id: result.id };
  if (input.block) notify(ctx, `user:${ctx.user.id}`);
  // A concurrent retry of the same operation returns the other request's id;
  // only the request that stored the report mails the operator.
  if (result.id === id)
    ctx.waitUntil(
      mailOperator(
        ctx,
        id,
        mailText(id, input, target, ctx.user.id),
        input.reason,
      ),
    );
  return result;
}
