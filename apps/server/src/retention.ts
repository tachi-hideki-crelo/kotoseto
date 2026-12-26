import type { Env } from "@taskroom/api/context";
import { planLimitsEnabled, planSql } from "@taskroom/api/plan";
import { digest } from "@taskroom/api/services";
import { deliverEmail, emailReady, reserveMail } from "@taskroom/auth/email";
import { taskExpirySql } from "@taskroom/db/task-retention";
import {
  PLAN_LIMITS,
  retentionCutoff,
  retentionPeriod,
} from "@taskroom/shared";
import { APIError } from "better-auth/api";

export const RETENTION_GRACE_DAYS = 30;
// Members are warned at least 7 days ahead. The daily run drifts by a little, so
// the threshold lies halfway between two runs: the one 8 days before the end
// always warns, and the one 9 days before never does.
export const RETENTION_WARNING_DAYS = 8.5;
// The least notice the members get before anything is deleted.
const RETENTION_MIN_NOTICE_DAYS = 7;

const FREE_PERIOD = retentionPeriod(PLAN_LIMITS.free.retentionMonths);
const PLUS_PERIOD = retentionPeriod(PLAN_LIMITS.plus.retentionMonths);

const completion = "COALESCE(t.completed_at,t.updated_at)";
// The cutoffs are compared as text, which would put '' or '0000' before any
// date. Only a real date written the way the app writes it survives this
// round trip; a task with anything else is kept.
export const realCompletionSql = `strftime('%Y-%m-%dT%H:%M:%fZ',${completion})=${completion}`;

/**
 * Completed tasks past their retention: `matching` selects them all, `oldest`
 * the first `limit`. Both take `values`.
 */
export function expiredTasks(env: Env, now: Date, limit: number) {
  // CROSS JOIN keeps projects outside, so that each project's tasks are found
  // through task_history_idx; a plain JOIN lets SQLite scan every task.
  const { matching, values } = planLimitsEnabled(env)
    ? {
        // The host's plan is read again: Plus may have come since the tiers
        // were brought up to date, and a deleted task does not come back.
        matching: `SELECT t.id FROM projects p CROSS JOIN tasks t ON t.project_id=p.id WHERE t.status='done' AND ${completion}<=CASE WHEN p.retention_tier='plus' OR (${planSql("p.host_id", now)})='plus' THEN ? ELSE ? END AND ${realCompletionSql}`,
        values: [
          retentionCutoff(now, PLAN_LIMITS.plus.retentionMonths),
          retentionCutoff(now, PLAN_LIMITS.free.retentionMonths),
        ],
      }
    : {
        // A project that had Plus before the switch was turned off keeps its
        // history until the switch is back on. So does one whose host has Plus
        // now: the switch may go off before a cleanup has recorded the tier.
        matching: `SELECT t.id FROM tasks t WHERE t.status='done' AND ${taskExpirySql}<=? AND t.project_id NOT IN (SELECT p.id FROM projects p WHERE p.retention_tier='plus' OR (${planSql("p.host_id", now)})='plus')`,
        values: [now.toISOString()],
      };
  return {
    matching,
    oldest: `${matching} ORDER BY ${completion},t.id LIMIT ${limit}`,
    values,
  };
}

// How far a project (as "p") is in its grace period.
const stageSql =
  "CASE WHEN p.retention_warned_at IS NULL THEN 'start' ELSE 'soon' END";

/**
 * Brings projects.retention_tier in line with each host's current plan. A
 * project that loses Plus keeps the long retention for a grace period, and its
 * members are told when that starts and again before it ends. The grace ends
 * only after that second notice: when the job or the switch was off at the time
 * for it, the deadline moves so that the notice still comes in time. One batch,
 * so all or nothing, and a single query of the daily maintenance's D1 budget.
 */
export async function reconcileRetention(env: Env, now: Date): Promise<void> {
  const inDays = (days: number) =>
    new Date(now.getTime() + days * 86_400_000).toISOString();
  const plan = planSql("projects.host_id", now);
  const japanDate = (format: "%m" | "%d") =>
    `CAST(strftime('${format}',p.retention_grace_until,'+9 hours') AS INTEGER)`;
  // The order matters. Plus clears a grace period before anything else can
  // touch it. A late one is moved, and only then warned about, so the notices
  // carry the new date. The stage of a notice is what was recorded, not a date
  // compared again: another run at about the same time adds none.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE projects SET retention_tier='plus',retention_grace_until=NULL,retention_mail=NULL,retention_mail_failed_at=NULL,retention_warned_at=NULL WHERE (${plan})='plus' AND (retention_tier<>'plus' OR retention_grace_until IS NOT NULL OR retention_mail IS NOT NULL OR retention_warned_at IS NOT NULL)`,
    ),
    env.DB.prepare(
      "UPDATE projects SET retention_tier='free',retention_grace_until=NULL,retention_mail=NULL,retention_mail_failed_at=NULL,retention_warned_at=NULL WHERE retention_grace_until<=? AND retention_warned_at IS NOT NULL",
    ).bind(now.toISOString()),
    env.DB.prepare(
      "UPDATE projects SET retention_grace_until=? WHERE retention_grace_until<? AND retention_warned_at IS NULL",
    ).bind(inDays(RETENTION_WARNING_DAYS), inDays(RETENTION_MIN_NOTICE_DAYS)),
    env.DB.prepare(
      `UPDATE projects SET retention_grace_until=?,retention_warned_at=NULL WHERE retention_tier='plus' AND retention_grace_until IS NULL AND (${plan})='free'`,
    ).bind(inDays(RETENTION_GRACE_DAYS)),
    env.DB.prepare(
      "UPDATE projects SET retention_warned_at=? WHERE retention_grace_until<=? AND retention_warned_at IS NULL",
    ).bind(now.toISOString(), inDays(RETENTION_WARNING_DAYS)),
    env.DB.prepare(
      `INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,title,event_key,created_at)
      SELECT lower(hex(randomblob(16))),m.user_id,p.id,'retention','「'||p.name||'」で、完了から${FREE_PERIOD}を過ぎたタスクは、'||${japanDate("%m")}||'月'||${japanDate("%d")}||'日から削除されます','retention:'||${stageSql}||':'||p.id||':'||p.retention_grace_until||':'||m.user_id,?
      FROM projects p JOIN project_members m ON m.project_id=p.id WHERE p.retention_grace_until IS NOT NULL`,
    ).bind(now.toISOString()),
  ]);
}

const MAIL_HOSTS_PER_RUN = 10;
const MAIL_PROJECT_LINES = 20;

type GracedProject = {
  id: string;
  name: string;
  hostId: string;
  email: string;
  until: string;
  stage: "start" | "soon";
};

const japanDay = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
});

// `projects` are one host's, earliest deadline first.
function retentionMail(env: Env, projects: GracedProject[]): string {
  const lines = projects.slice(0, MAIL_PROJECT_LINES).map(
    // A name stays on its line, so it cannot pass for text of the mail.
    ({ name, until }) =>
      `・${name.replace(/[\n\v\f\r\u0085\u2028\u2029]+/g, " ")}（${japanDay.format(new Date(until))}から）`,
  );
  if (projects.length > MAIL_PROJECT_LINES)
    lines.push(`ほか ${projects.length - MAIL_PROJECT_LINES} 件`);
  return `次のプロジェクトで、完了したタスクの保存期間が${PLUS_PERIOD}から${FREE_PERIOD}に変わります。
完了から${FREE_PERIOD}を過ぎたタスクは、書いてある日から削除されます。

${lines.join("\n")}

残しておきたい内容は、その日までに控えてください。
${env.APP_ORIGIN}`;
}

async function sendRetentionMails(env: Env, now: Date): Promise<number> {
  // A host is due when any project has not been mailed at its current stage.
  // The mail then covers all of that host's projects in a grace period. A host
  // back on Plus is left out even if reconcileRetention has not run since.
  // Hosts whose mail failed come last, the longest waiting first, so that mails
  // that keep failing never use up every night's share.
  const { results } = await env.DB.prepare(
    `WITH graced AS (
      SELECT p.id,p.name,p.host_id AS hostId,u.email,p.retention_grace_until AS until,p.retention_mail AS mailed,p.retention_mail_failed_at AS failed,
        ${stageSql} AS stage
      FROM projects p JOIN user u ON u.id=p.host_id
      WHERE p.retention_grace_until>? AND u.suspended_at IS NULL AND u.deleted_at IS NULL AND (${planSql("p.host_id", now)})='free'
    ), due AS (
      SELECT hostId,MIN(until) AS first,COALESCE(MAX(failed),'') AS failed FROM graced WHERE mailed IS NOT stage
      GROUP BY hostId ORDER BY failed,first,hostId LIMIT ${MAIL_HOSTS_PER_RUN + 1}
    )
    SELECT g.id,g.name,g.hostId,g.email,g.until,g.stage
    FROM due d JOIN graced g ON g.hostId=d.hostId
    ORDER BY d.failed,d.first,d.hostId,g.until,g.id`,
  )
    .bind(now.toISOString())
    .all<GracedProject>();
  const hosts = new Map<string, GracedProject[]>();
  for (const project of results) {
    const list = hosts.get(project.hostId);
    if (list) list.push(project);
    else hosts.set(project.hostId, [project]);
  }
  const deferred = () =>
    console.warn(JSON.stringify({ event: "retention_mail_deferred" }));
  let sent = 0;
  let tried = 0;
  for (const [hostId, projects] of hosts) {
    // One host more than a run may mail is read, to know that some are left.
    if (tried++ === MAIL_HOSTS_PER_RUN) {
      deferred();
      break;
    }
    const { email } = projects[0];
    try {
      await reserveMail(env, email, now.getTime(), "retention", {
        perRecipient: false,
      });
    } catch (cause) {
      if (!(cause instanceof APIError)) throw cause;
      deferred();
      break;
    }
    const text = retentionMail(env, projects);
    // Resend remembers a key for 24 hours. In that time it refuses the key with
    // other content and drops the same mail sent again, so the key follows the
    // content. A retry on the next night can fall just outside that window; the
    // host may then get the same mail twice.
    const id = `retention:${hostId}:${await digest(text)}`;
    try {
      await deliverEmail(env, {
        email,
        id,
        subject: "【コトセト】完了したタスクの保存期間が変わります",
        text,
      });
    } catch {
      console.warn(JSON.stringify({ event: "retention_mail_send_failed" }));
      await env.DB.prepare(
        "UPDATE projects SET retention_mail_failed_at=? WHERE host_id=? AND retention_grace_until IS NOT NULL",
      )
        .bind(now.toISOString(), hostId)
        .run();
      continue;
    }
    sent++;
    // A project whose deadline or host changed meanwhile was not told this.
    // The host can be reached again, so an earlier failure no longer counts.
    await env.DB.batch([
      ...projects.map((project) =>
        env.DB.prepare(
          "UPDATE projects SET retention_mail=? WHERE id=? AND retention_grace_until=? AND host_id=?",
        ).bind(project.stage, project.id, project.until, hostId),
      ),
      env.DB.prepare(
        "UPDATE projects SET retention_mail_failed_at=NULL WHERE host_id=? AND retention_mail_failed_at IS NOT NULL",
      ).bind(hostId),
    ]);
  }
  return sent;
}

/**
 * Mails each host whose projects are in a grace period, once when it starts and
 * once before it ends. Returns the number of mails sent.
 */
export async function mailRetentionNotices(
  env: Env,
  now = new Date(),
): Promise<number> {
  if (!planLimitsEnabled(env) || !emailReady(env)) return 0;
  try {
    return await sendRetentionMails(env, now);
  } catch {
    console.error(JSON.stringify({ event: "retention_mail_failed" }));
    throw new Error("RetentionMailFailed");
  }
}
