import type { Task, TaskFields } from "./index";
import { timelineRange } from "./timeline";

type Period = Pick<Task, "startDate" | "startAt" | "dueDate" | "dueAt">;
export function calendarTaskRange(task: Period, week = false) {
  const range = timelineRange(task);
  if (!range) return null;
  const period =
    Boolean(task.startDate || task.startAt) &&
    Boolean(task.dueDate || task.dueAt);
  if (period) {
    if (week && task.startAt && task.dueAt) {
      return { start: task.startAt, end: task.dueAt, allDay: false, period };
    }
    // FullCalendar ends are exclusive; task deadlines include their final day.
    const end = new Date(`${range.end}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    return {
      start: range.start,
      end: end.toISOString().slice(0, 10),
      allDay: true,
      period,
    };
  }
  const point = task.dueAt ?? task.dueDate ?? task.startAt ?? task.startDate;
  return {
    start: point as string,
    allDay: Boolean(task.dueDate ?? task.startDate),
    period,
  };
}

export function shiftTaskPeriod(
  task: Period,
  delta: { years: number; months: number; days: number; milliseconds: number },
): Pick<TaskFields, "startDate" | "startAt" | "dueDate" | "dueAt"> {
  const shift = (value: string | null | undefined, dateOnly: boolean) => {
    if (!value) return null;
    const offset = dateOnly ? 0 : 9 * 60 * 60 * 1000;
    const date = new Date(
      dateOnly ? `${value}T00:00:00Z` : Date.parse(value) + offset,
    );
    date.setUTCFullYear(date.getUTCFullYear() + delta.years);
    date.setUTCMonth(date.getUTCMonth() + delta.months);
    date.setUTCDate(date.getUTCDate() + delta.days);
    date.setTime(date.getTime() + delta.milliseconds);
    return dateOnly
      ? date.toISOString().slice(0, 10)
      : new Date(date.getTime() - offset).toISOString();
  };
  return {
    startDate: shift(task.startDate, true),
    startAt: shift(task.startAt, false),
    dueDate: shift(task.dueDate, true),
    dueAt: shift(task.dueAt, false),
  };
}
