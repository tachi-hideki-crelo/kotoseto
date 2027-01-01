import type { Env } from "@taskroom/api/context";
import {
  parseRecurringRow,
  type RecurringRow,
  recurringColumns,
} from "@taskroom/api/recurring";
import { keptCategoriesSql } from "@taskroom/api/services";
import { recurrenceDates, reminderTime, tokyoDate } from "@taskroom/shared";

// Separate from reminders/push: at most 31 D1 statements per invocation,
// below the free-tier limit. Cursors recover unfinished batches on later runs.
export async function generateRecurringTasks(env: Env, now = new Date()) {
  try {
    const count = await generateDueTasks(env, now);
    if (count)
      console.info(
        JSON.stringify({ event: "recurring_tasks_generated", count }),
      );
    return count;
  } catch (cause) {
    // Do not forward D1 messages, task contents or bound values into cron logs.
    const allowed = [
      "RecurringTaskStoredDataInvalid",
      "RecurringTaskDatesInvalid",
      "RecurringTaskSyncFailed",
    ];
    throw new Error(
      cause instanceof Error && allowed.includes(cause.message)
        ? cause.message
        : "RecurringTaskGenerationFailed",
    );
  }
}
async function generateDueTasks(env: Env, now: Date) {
  const today = tokyoDate(now);
  const due = await env.DB.prepare(
    `SELECT ${recurringColumns} FROM recurring_tasks r WHERE r.active=1 AND r.next_add_date<=? AND EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=r.project_id AND m.user_id=r.creator_id) AND NOT EXISTS(SELECT 1 FROM user cu WHERE cu.id=r.creator_id AND cu.suspended_at IS NOT NULL) ORDER BY r.next_add_date,r.id LIMIT 10`,
  )
    .bind(today)
    .all<RecurringRow>();
  const changed = new Set<string>();
  let generated = 0;
  for (const row of due.results) {
    const record = parseRecurringRow(row);
    const dates = recurrenceDates(
      record.template,
      record.rule,
      row.nextOccurrence,
    );
    if (!dates) throw new Error("RecurringTaskDatesInvalid");
    const next = recurrenceDates(
      record.template,
      record.rule,
      row.nextOccurrence + 1,
    );
    const taskId = `repeat-${row.id}-${row.nextOccurrence}`;
    const timestamp = now.toISOString();
    const results = await env.DB.batch([
      env.DB.prepare(`INSERT INTO tasks(id,project_id,title,description,status,priority,assignee_id,start_date,start_at,due_date,due_at,remind_at,version,source_message_id,created_at,updated_at,completed_at,recurring_task_id,recurring_occurrence,category_ids)
        SELECT ?,r.project_id,json_extract(r.template_json,'$.title'),json_extract(r.template_json,'$.description'),'todo',json_extract(r.template_json,'$.priority'),CASE WHEN EXISTS(SELECT 1 FROM project_members a WHERE a.project_id=r.project_id AND a.user_id=json_extract(r.template_json,'$.assigneeId')) THEN json_extract(r.template_json,'$.assigneeId') ELSE NULL END,?,?,?,?,?,1,NULL,?,?,NULL,r.id,?,${keptCategoriesSql("json_extract(r.template_json,'$.categoryIds')", "r.project_id")}
        FROM recurring_tasks r WHERE r.id=? AND r.version=? AND r.active=1 AND r.next_occurrence=? AND r.next_add_date<=? AND EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=r.project_id AND m.user_id=r.creator_id) AND NOT EXISTS(SELECT 1 FROM user cu WHERE cu.id=r.creator_id AND cu.suspended_at IS NOT NULL)
        ON CONFLICT(recurring_task_id,recurring_occurrence) DO NOTHING`).bind(
        taskId,
        dates.startDate,
        dates.startAt,
        dates.dueDate,
        dates.dueAt,
        reminderTime(dates),
        timestamp,
        timestamp,
        row.nextOccurrence,
        row.id,
        row.version,
        row.nextOccurrence,
        today,
      ),
      env.DB.prepare(
        "UPDATE recurring_tasks SET next_occurrence=?,next_add_date=?,active=?,version=version+1,updated_at=? WHERE id=? AND version=? AND next_occurrence=? AND EXISTS(SELECT 1 FROM tasks WHERE id=? AND recurring_task_id=? AND recurring_occurrence=?)",
      ).bind(
        row.nextOccurrence + 1,
        next?.addDate ?? null,
        next ? 1 : 0,
        timestamp,
        row.id,
        row.version,
        row.nextOccurrence,
        taskId,
        row.id,
        row.nextOccurrence,
      ),
      env.DB.prepare(
        "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at,actor_id) SELECT ?,t.assignee_id,t.project_id,'assignment',t.id,t.title,?,?,? FROM tasks t JOIN project_members m ON m.project_id=t.project_id AND m.user_id=t.assignee_id WHERE t.id=? AND t.created_at=? AND t.assignee_id IS NOT NULL AND t.assignee_id!=? AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=t.assignee_id AND b.blocked_id=?)",
      ).bind(
        crypto.randomUUID(),
        `recurring:${row.id}:${row.nextOccurrence}`,
        timestamp,
        row.creatorId,
        taskId,
        timestamp,
        row.creatorId,
        row.creatorId,
      ),
    ]);
    if (results[0].meta.changes) {
      generated++;
      changed.add(row.projectId);
    }
  }
  for (const projectId of changed) {
    const response = await env.SYNC.get(env.SYNC.idFromName(projectId)).fetch(
      "https://sync.internal/publish",
      { method: "POST" },
    );
    if (!response.ok) throw new Error("RecurringTaskSyncFailed");
  }
  return generated;
}
