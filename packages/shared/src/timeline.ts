import { validDateOnly } from "./calendar-date";
import { deadline, type Task, tokyoDate } from "./index";

type Period = Pick<Task, "startDate" | "startAt" | "dueDate" | "dueAt">;
export function timelineRange(task: Period) {
  const start =
    task.startDate ?? (task.startAt ? tokyoDate(task.startAt) : null);
  const end = deadline(task);
  if (!start && !end) return null;
  return { start: start ?? (end as string), end: end ?? (start as string) };
}

export function timelineDays(month: string): string[] {
  const first = `${month}-01`;
  if (!validDateOnly(first)) return [];
  const cursor = new Date(`${first}T00:00:00Z`);
  const days: string[] = [];
  while (cursor.toISOString().startsWith(month)) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

// Clip cross-month periods to this window; keep the original dates for labels.
export function timelineSpan(task: Period, days: string[]) {
  const range = timelineRange(task),
    first = days[0],
    last = days.at(-1);
  if (!range || !first || !last || range.end < first || range.start > last)
    return null;
  const start = range.start < first ? first : range.start;
  const end = range.end > last ? last : range.end;
  const offset = days.indexOf(start),
    endOffset = days.indexOf(end);
  if (offset < 0 || endOffset < offset) return null;
  return {
    ...range,
    offset,
    length: endOffset - offset + 1,
    continuesBefore: range.start < first,
    continuesAfter: range.end > last,
  };
}
