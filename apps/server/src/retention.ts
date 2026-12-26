import type { Env } from "@taskroom/api/context";
import { planLimitsEnabled, planSql } from "@taskroom/api/plan";
import { taskExpirySql } from "@taskroom/db/task-retention";
import { PLAN_LIMITS, retentionCutoff } from "@taskroom/shared";

export const RETENTION_GRACE_DAYS = 30;
// Members are warned at least 7 days ahead. The daily run drifts by a little, so
// the threshold lies halfway between two runs: the one 8 days before the end
// always warns, and the one 9 days before never does.
export const RETENTION_WARNING_DAYS = 8.5;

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
        matching: `SELECT t.id FROM projects p CROSS JOIN tasks t ON t.project_id=p.id WHERE t.status='done' AND ${completion}<=CASE p.retention_tier WHEN 'plus' THEN ? ELSE ? END AND ${realCompletionSql}`,
        values: [
          retentionCutoff(now, PLAN_LIMITS.plus.retentionMonths),
          retentionCutoff(now, PLAN_LIMITS.free.retentionMonths),
        ],
      }
    : {
        // A project that had Plus before the switch was turned off keeps its
        // history until the switch is back on.
        matching: `SELECT t.id FROM tasks t WHERE t.status='done' AND ${taskExpirySql}<=? AND t.project_id NOT IN (SELECT id FROM projects WHERE retention_tier='plus')`,
        values: [now.toISOString()],
      };
  return {
    matching,
    oldest: `${matching} ORDER BY ${completion},t.id LIMIT ${limit}`,
    values,
  };
}

/**
 * Brings projects.retention_tier in line with each host's current plan. A
 * project that loses Plus keeps the long retention for a grace period, and its
 * members are told when that starts and again before it ends. One batch, so
 * all or nothing, and a single query of the daily maintenance's D1 budget.
 */
export async function reconcileRetention(env: Env, now: Date): Promise<void> {
  const inDays = (days: number) =>
    new Date(now.getTime() + days * 86_400_000).toISOString();
  const plan = planSql("projects.host_id", now);
  const japanDate = (format: "%m" | "%d") =>
    `CAST(strftime('${format}',p.retention_grace_until,'+9 hours') AS INTEGER)`;
  // The order matters: Plus clears a grace period before an expired one can
  // shorten the retention.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE projects SET retention_tier='plus',retention_grace_until=NULL,retention_mail=NULL WHERE (${plan})='plus' AND (retention_tier<>'plus' OR retention_grace_until IS NOT NULL OR retention_mail IS NOT NULL)`,
    ),
    env.DB.prepare(
      "UPDATE projects SET retention_tier='free',retention_grace_until=NULL,retention_mail=NULL WHERE retention_grace_until<=?",
    ).bind(now.toISOString()),
    env.DB.prepare(
      `UPDATE projects SET retention_grace_until=? WHERE retention_tier='plus' AND retention_grace_until IS NULL AND (${plan})='free'`,
    ).bind(inDays(RETENTION_GRACE_DAYS)),
    env.DB.prepare(
      `INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,title,event_key,created_at)
      SELECT lower(hex(randomblob(16))),m.user_id,p.id,'retention','「'||p.name||'」で、完了から半年を過ぎたタスクは、'||${japanDate("%m")}||'月'||${japanDate("%d")}||'日から削除されます','retention:'||CASE WHEN p.retention_grace_until<=? THEN 'soon' ELSE 'start' END||':'||p.id||':'||p.retention_grace_until||':'||m.user_id,?
      FROM projects p JOIN project_members m ON m.project_id=p.id WHERE p.retention_grace_until IS NOT NULL`,
    ).bind(inDays(RETENTION_WARNING_DAYS), now.toISOString()),
  ]);
}
