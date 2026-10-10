// SQLite evaluates the anniversary in Japan time. Feb 29 expires on Feb 28
// in the following year, at the same time of day. Keep this in sync with
// completedTaskExpiresAt in @taskroom/shared (covered by database tests).
export const taskCompletionSql = "COALESCE(completed_at,updated_at)";
export const taskExpirySql = `strftime('%Y-%m-%dT%H:%M:%fZ',${taskCompletionSql},'+9 hours','+1 year',CASE WHEN strftime('%m-%d',${taskCompletionSql},'+9 hours')='02-29' THEN '-1 day' ELSE '+0 day' END,'-9 hours')`;
