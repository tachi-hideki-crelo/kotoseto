import { type Task, tokyoDate } from "@taskroom/shared";
import { normalizeTimeInput } from "./time-input";

type TaskDeadline = Pick<Task, "dueDate" | "dueAt">;

export function deadlineInput(task: TaskDeadline | null | undefined): string {
  return task?.dueDate ?? (task?.dueAt ? tokyoDate(task.dueAt) : "");
}

export function deadlineTimeInput(
  task: TaskDeadline | null | undefined,
): string {
  if (!task?.dueAt) return "";
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Tokyo",
  }).format(new Date(task.dueAt));
}

export function deadlineFields(
  task: TaskDeadline | null | undefined,
  inputDate: string,
  inputTime: string,
): TaskDeadline | null {
  const dueDate = inputDate.trim();
  const rawTime = inputTime.trim();
  // "9" or "9:5" are completed to HH:mm; anything else unusable stays invalid.
  const time = rawTime ? normalizeTimeInput(rawTime) : "";
  if (rawTime && !time) return null;
  if (!time) return { dueDate: dueDate || null, dueAt: null };
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(time);
  const midnight = new Date(`${dueDate}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
    Number.isNaN(midnight.getTime()) ||
    midnight.toISOString().slice(0, 10) !== dueDate ||
    !timeMatch ||
    Number(timeMatch[1]) > 23 ||
    Number(timeMatch[2]) > 59
  )
    return null;
  if (
    task?.dueAt &&
    dueDate === deadlineInput(task) &&
    time === deadlineTimeInput(task)
  ) {
    return { dueDate: null, dueAt: task.dueAt };
  }
  const timestamp = new Date(`${dueDate}T${time}:00+09:00`);
  return { dueDate: null, dueAt: timestamp.toISOString() };
}
