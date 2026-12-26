import { z } from "zod";
import type { Task } from "./index";

const idSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/);
const tokyoDate = (value: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));

export const GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.app.created",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
] as const;
export const calendarSettingsSchema = z
  .object({
    enabled: z.boolean(),
    taskScope: z.enum(["assigned", "projects"]),
    projectIds: z
      .array(idSchema)
      .max(100)
      .transform((ids) => [...new Set(ids)]),
    version: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (value) =>
      !value.enabled ||
      value.taskScope !== "projects" ||
      value.projectIds.length > 0,
    "同期するプロジェクトを選択してください",
  );
export type CalendarSettings = z.infer<typeof calendarSettingsSchema>;
export interface GoogleCalendarStatus {
  available: boolean;
  authorized: boolean;
  enabled: boolean;
  taskScope: "assigned" | "projects";
  projectIds: string[];
  version: number;
  calendarCreated: boolean;
  syncing: boolean;
  lastSyncAt: string | null;
  error: string | null;
  creationUncertain: boolean;
  calendarMissing: boolean;
  // Whether the user's plan includes the sync.
  planAllowed: boolean;
}
const nextDate = (date: string) => {
  const next = new Date(
    Date.parse(date + "T00:00:00Z") + 86400000,
  ).toISOString();
  if (!/^\d{4}-/.test(next)) throw new Error("CalendarTaskDateInvalid");
  return next.slice(0, 10);
};
const escapeText = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function googleTaskEvent(
  task: Pick<
    Task,
    | "id"
    | "title"
    | "description"
    | "status"
    | "startDate"
    | "startAt"
    | "dueDate"
    | "dueAt"
  >,
  projectName: string,
  owner: string,
  origin: string,
) {
  const labels = { todo: "未着手", in_progress: "進行中", done: "完了" };
  const source = origin + "/";
  const base = {
    summary: (task.status === "done" ? "✓ " : "") + task.title,
    description: escapeText(
      "プロジェクト：" +
        projectName +
        "\n状態：" +
        labels[task.status] +
        (task.description ? "\n\n" + task.description : "") +
        "\n\nコトセト：" +
        source,
    ),
    visibility: "private",
    transparency: "transparent",
    reminders: { useDefault: false },
    extendedProperties: {
      private: { kotosetoTask: task.id, kotosetoOwner: owner },
    },
  };
  if (task.dueAt) {
    const end = new Date(task.dueAt).toISOString();
    const candidate =
      task.startAt ??
      (task.startDate ? task.startDate + "T00:00:00+09:00" : null);
    const start =
      candidate && Date.parse(candidate) < Date.parse(end)
        ? new Date(candidate).toISOString()
        : new Date(Date.parse(end) - 30 * 60000).toISOString();
    return {
      ...base,
      start: { dateTime: start, timeZone: "Asia/Tokyo" },
      end: { dateTime: end, timeZone: "Asia/Tokyo" },
    };
  }
  if (!task.dueDate) throw new Error("CalendarTaskHasNoDeadline");
  const start =
    task.startDate ?? (task.startAt ? tokyoDate(task.startAt) : task.dueDate);
  return {
    ...base,
    start: { date: start },
    end: { date: nextDate(task.dueDate) },
  };
}
