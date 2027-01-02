import { ORPCError } from "@orpc/server";
import { idSchema } from "@taskroom/shared";
import { z } from "zod";
import type { Context } from "./context";
import {
  readWidgetRanges,
  usableWidgetSlots,
  type WidgetSlot,
  widgetSlotSchema,
} from "./mobile";
import { member, rows, type TaskRow, taskColumns, toTask } from "./services";

export const widgetMonthSchema = z
  .string()
  .regex(/^(20\d{2})-(0[1-9]|1[0-2])$/);
export const widgetDaySchema = z
  .string()
  .regex(/^20\d{2}-(0[1-9]|1[0-2])-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    );
  }, "有効な日付を指定してください");
export const widgetCalendarInput = z.object({
  slot: z.coerce.number().int().min(1).max(4),
  month: widgetMonthSchema,
});
export const widgetDayInput = z.object({
  slot: z.coerce.number().int().min(1).max(4),
  date: widgetDaySchema,
  cursor: z
    .object({ updatedAt: z.iso.datetime({ offset: true }), id: idSchema })
    .optional(),
});

async function calendarFilter(ctx: Context, slot: number) {
  const saved = await rows<WidgetSlot>(
    ctx,
    "SELECT slot,kind,project_id AS projectId,assignee,period,priority FROM widget_slots WHERE user_id=? AND slot=?",
    ctx.user.id,
    slot,
  );
  const config = saved[0] ?? {
    slot,
    kind: slot === 2 ? "calendar" : "mine",
    projectId: null,
    assignee: "me",
    period: "month",
    priority: "all",
    sort: "due",
    name: null,
    addButton: false,
  };
  if (config.kind !== "calendar" || !widgetSlotSchema.safeParse(config).success)
    throw new ORPCError("BAD_REQUEST", {
      message: "カレンダーの表示枠を選択してください",
    });
  // A locked slot matches no task instead of failing: the Android widget would
  // report an error as a missing permission.
  const locked = slot > (await usableWidgetSlots(ctx));
  if (config.projectId && !locked) await member(ctx, config.projectId);
  // Calendars keep completed tasks on their dates, like the app's calendar views.
  const filters = [
    "EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=tasks.project_id AND m.user_id=?)",
  ];
  const values: unknown[] = [ctx.user.id];
  if (locked) filters.push("0");
  if (config.projectId) {
    filters.push("project_id=?");
    values.push(config.projectId);
  }
  if (config.assignee === "me") {
    filters.push("assignee_id=?");
    values.push(ctx.user.id);
  } else if (config.assignee === "unassigned")
    filters.push("assignee_id IS NULL");
  if (config.priority !== "all") {
    filters.push("priority=?");
    values.push(config.priority);
  }
  return { config, filters, values };
}

const widgetDueDay =
  "COALESCE(due_date,substr(datetime(due_at,'+9 hours'),1,10))";

export async function readWidgetCalendar(
  ctx: Context,
  input: z.infer<typeof widgetCalendarInput>,
) {
  const { filters, values } = await calendarFilter(ctx, input.slot);
  const start = `${input.month}-01`;
  const first = new Date(`${start}T00:00:00Z`);
  const end = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  )
    .toISOString()
    .slice(0, 10);
  const days = await rows<{ date: string; count: number }>(
    ctx,
    `SELECT ${widgetDueDay} AS date,COUNT(*) AS count FROM tasks WHERE ${filters.join(" AND ")} AND ${widgetDueDay} BETWEEN ? AND ? GROUP BY ${widgetDueDay} ORDER BY date`,
    ...values,
    start,
    end,
  );
  const ranges = await readWidgetRanges(
    ctx,
    "tasks",
    "",
    filters,
    values,
    start,
    end,
  );
  return { slot: input.slot, month: input.month, days, ranges };
}

export async function readWidgetDay(
  ctx: Context,
  input: z.infer<typeof widgetDayInput>,
) {
  const { config, filters, values } = await calendarFilter(ctx, input.slot);
  filters.push(`${widgetDueDay}=?`);
  values.push(input.date);
  if (input.cursor) {
    const cursorTime = new Date(input.cursor.updatedAt).toISOString();
    filters.push("(updated_at<? OR (updated_at=? AND id<?))");
    values.push(cursorTime, cursorTime, input.cursor.id);
  }
  const found = await rows<TaskRow>(
    ctx,
    `SELECT ${taskColumns} FROM tasks WHERE ${filters.join(" AND ")} ORDER BY updated_at DESC,id DESC LIMIT 51`,
    ...values,
  );
  const tasks = found.slice(0, 50).map(toTask);
  const last = tasks.at(-1);
  return {
    date: input.date,
    config,
    tasks,
    nextCursor:
      found.length > 50 && last
        ? { updatedAt: last.updatedAt, id: last.id }
        : null,
  };
}
