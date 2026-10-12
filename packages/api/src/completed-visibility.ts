import { taskCompletionSql } from "@taskroom/db/task-retention";
import type { CompletedTaskVisibility } from "@taskroom/shared";

// Keep the same Japan-time, month-end clamping as isTaskVisible. Filtering
// before LIMIT also makes counts and cursor pages accurate when rows are hidden.
export function completedVisibilitySql(visibility: CompletedTaskVisibility) {
  if (visibility === "keep") return null;
  if (visibility === "immediate") return "status<>'done'";
  const completed = `julianday(${taskCompletionSql})`;
  const expiry =
    visibility === "7_days"
      ? `${completed}+7`
      : `julianday(strftime('%Y-%m-%d',${taskCompletionSql},'+9 hours','start of month','+${visibility === "1_month" ? 1 : 3} months',
         printf('+%d days',min(CAST(strftime('%d',${taskCompletionSql},'+9 hours') AS INTEGER),CAST(strftime('%d',${taskCompletionSql},'+9 hours','start of month','+${visibility === "1_month" ? 2 : 4} months','-1 day') AS INTEGER))-1))
         ||'T'||strftime('%H:%M:%f',${taskCompletionSql},'+9 hours')||'+09:00')`;
  return `(status<>'done' OR ${completed} IS NULL OR (${expiry})>julianday(?))`;
}
