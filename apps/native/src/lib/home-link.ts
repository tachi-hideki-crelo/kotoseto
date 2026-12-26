import type { WidgetSlot } from "@taskroom/api/mobile";
import {
  deadline,
  idSchema,
  type Plan,
  type Task,
  tokyoDate,
  widgetLimit,
} from "@taskroom/shared";
import { z } from "zod";

export const HOME_MODES = [
  "page",
  "list",
  "calendar",
  "cards",
  "chat",
  "history",
  "notes",
] as const;
export type HomeMode = (typeof HOME_MODES)[number];
// The memo widget's add button links here to open an empty memo.
export const NEW_NOTE_LINK = "new";
const destination = z.object({
  project: idSchema.optional(),
  mode: z.enum(HOME_MODES).default("page"),
  message: idSchema.optional(),
  // A memo to open, from the memo widget.
  note: idSchema.optional(),
  widget: z.coerce.number().int().min(1).max(4).optional(),
  month: z
    .string()
    .regex(/^20\d{2}-(0[1-9]|1[0-2])$/)
    .optional(),
});
export function parseHomeLink(params: Record<string, unknown>) {
  if (
    !["project", "mode", "message", "note", "widget", "month"].some(
      (key) => params[key] !== undefined,
    )
  )
    return null;
  return destination.parse(params);
}
// The widget a link names. A slot the plan does not cover still carries its
// saved filters, so opening it would show the tasks the widget hides.
export function linkedWidget<
  T extends WidgetSlot & { accessRevoked: boolean; locked?: boolean },
>(slots: readonly T[], number: number, projects: readonly { id: string }[]): T {
  const slot = slots.find((item) => item.slot === number);
  if (slot?.locked) throw new Error("この表示枠は、今のプランでは使えません");
  if (
    !slot ||
    slot.accessRevoked ||
    (slot.projectId && !projects.some((item) => item.id === slot.projectId))
  )
    throw new Error("ウィジェットのアクセス権を確認してください");
  return slot;
}
// The open widget, or null once the plan no longer covers its slot.
export function usableWidget(
  config: WidgetSlot | null,
  plan: Plan | undefined,
): WidgetSlot | null {
  return config && config.slot <= widgetLimit(plan) ? config : null;
}
export function tasksForWidget(
  tasks: Task[],
  config: WidgetSlot,
  userId: string,
  calendar: boolean,
  today = tokyoDate(),
) {
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const last = end.toISOString().slice(0, 10);
  return tasks.filter((task) => {
    // Calendars keep completed tasks on their dates; lists show unfinished ones.
    if (
      (task.status === "done" && !calendar) ||
      (config.projectId && task.projectId !== config.projectId)
    )
      return false;
    const assignee = config.kind === "mine" ? "me" : config.assignee;
    if (assignee === "me" && task.assigneeId !== userId) return false;
    if (assignee === "unassigned" && task.assigneeId !== null) return false;
    if (config.priority !== "all" && task.priority !== config.priority)
      return false;
    if (calendar || config.period === "all") return true;
    const due = deadline(task);
    if (!due) return false;
    if (config.period === "today") return due === today;
    if (config.period === "week") return due >= today && due <= last;
    return due.startsWith(today.slice(0, 7)) && due >= today;
  });
}
