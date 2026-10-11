import { type Task, type TaskFields, validDateOnly } from "@taskroom/shared";

// A cross-view drop changes the deadline, keeping the start and any Tokyo time.
export function calendarDeadline(
  task: Pick<Task, "startDate" | "startAt" | "dueDate" | "dueAt">,
  day: string,
): Pick<TaskFields, "dueDate" | "dueAt"> | null {
  if (!validDateOnly(day)) return null;
  const time = task.dueAt
    ? new Date(Date.parse(task.dueAt) + 9 * 60 * 60 * 1000)
        .toISOString()
        .slice(11, 23)
    : null;
  const dueAt = time ? new Date(`${day}T${time}+09:00`).toISOString() : null;
  const start =
    task.startAt ??
    (task.startDate ? `${task.startDate}T00:00:00+09:00` : null);
  const end = dueAt ?? `${day}T23:59:59.999+09:00`;
  if (start && Date.parse(start) > Date.parse(end)) return null;
  return { dueDate: dueAt ? null : day, dueAt };
}
