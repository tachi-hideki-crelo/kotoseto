import { ORPCError } from "@orpc/server";
import { type Priority, prioritySchema, tokyoDate } from "@taskroom/shared";
import { z } from "zod";
import type { Context } from "./context";
import {
  LIMITS_OFF,
  planLimitError,
  planLimitSql,
  planLimitsEnabled,
  readPlan,
} from "./plan";
import { member, rows, sql } from "./services";

export const pushRegistrationSchema = z.object({
  installationId: z.uuid(),
  token: z
    .string()
    .regex(/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{16,128}\]$/),
  platform: z.enum(["ios", "android"]),
});

export const widgetSlotSchema = z
  .object({
    slot: z.number().int().min(1).max(4),
    // "notes" lists the user's own memos; the task filters do not apply to it.
    kind: z.enum(["calendar", "project", "mine", "notes"]),
    projectId: z
      .string()
      .regex(/^[\w-]{1,100}$/)
      .nullable(),
    assignee: z.enum(["all", "me", "unassigned"]),
    // "none" lists only tasks without a deadline.
    period: z.enum(["all", "today", "week", "month", "none"]),
    priority: z.union([prioritySchema, z.literal("all")]),
    // Task order for list widgets. Older clients omit it and keep the deadline order.
    sort: z.enum(["due", "priority", "updated"]).default("due"),
    // A custom widget title. Blank or omitted keeps the title derived from the kind.
    name: z
      .string()
      .trim()
      .max(30)
      .nullish()
      .transform((value) => value || null),
    // A memo widget's "add memo" button. Older clients omit it and keep it hidden.
    addButton: z.boolean().default(false),
  })
  .refine((v) => v.kind !== "calendar" || v.period !== "none", {
    message: "カレンダーでは期限未設定を選択できません",
  });
export type WidgetSlot = z.infer<typeof widgetSlotSchema>;

export async function registerPush(
  ctx: Context,
  input: z.infer<typeof pushRegistrationSchema>,
) {
  const existing = await sql(
    ctx,
    "SELECT user_id AS userId,session_id AS sessionId,token,platform FROM push_devices WHERE id=?",
    input.installationId,
  ).first<{
    userId: string;
    sessionId: string;
    token: string;
    platform: string;
  }>();
  const activeOther = await sql(
    ctx,
    "SELECT 1 FROM push_devices d WHERE d.token=? AND d.user_id!=? AND (d.session_id='local' OR EXISTS(SELECT 1 FROM session s WHERE s.id=d.session_id AND s.user_id=d.user_id AND s.expires_at>?))",
    input.token,
    ctx.user.id,
    Date.now(),
  ).first();
  if (activeOther)
    throw new ORPCError("FORBIDDEN", {
      message: "この端末の通知登録を変更できません",
    });
  if (
    existing?.userId === ctx.user.id &&
    existing.token === input.token &&
    existing.platform === input.platform &&
    existing.sessionId === ctx.sessionId
  )
    return { success: true };
  const now = new Date().toISOString();
  await ctx.env.DB.batch([
    sql(
      ctx,
      "DELETE FROM push_devices WHERE id=? AND user_id!=? AND session_id!='local' AND NOT EXISTS(SELECT 1 FROM session s WHERE s.id=push_devices.session_id AND s.user_id=push_devices.user_id AND s.expires_at>?)",
      input.installationId,
      ctx.user.id,
      Date.now(),
    ),
    sql(
      ctx,
      "DELETE FROM push_devices WHERE token=? AND (user_id=? OR (session_id!='local' AND NOT EXISTS(SELECT 1 FROM session s WHERE s.id=push_devices.session_id AND s.user_id=push_devices.user_id AND s.expires_at>?)))",
      input.token,
      ctx.user.id,
      Date.now(),
    ),
    sql(
      ctx,
      "INSERT INTO push_devices(id,user_id,session_id,token,platform,registered_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET session_id=excluded.session_id,token=excluded.token,platform=excluded.platform,registered_at=excluded.registered_at WHERE push_devices.user_id=excluded.user_id",
      input.installationId,
      ctx.user.id,
      ctx.sessionId,
      input.token,
      input.platform,
      now,
    ),
  ]);
  const registered = await sql(
    ctx,
    "SELECT user_id AS userId,token FROM push_devices WHERE id=?",
    input.installationId,
  ).first<{ userId: string; token: string }>();
  if (registered?.userId !== ctx.user.id || registered.token !== input.token)
    throw new ORPCError("FORBIDDEN", {
      message: "この端末の通知登録を変更できません",
    });
  return { success: true };
}

export async function unregisterPush(ctx: Context, installationId: string) {
  await sql(
    ctx,
    "DELETE FROM push_devices WHERE id=? AND user_id=?",
    installationId,
    ctx.user.id,
  ).run();
  return { success: true };
}

// Slots numbered above this are locked on the user's own plan.
export async function usableWidgetSlots(ctx: Context): Promise<number> {
  if (!planLimitsEnabled(ctx.env)) return LIMITS_OFF.widgets;
  const row = await sql(
    ctx,
    `SELECT ${planLimitSql(ctx.env, "widgets", "?")} AS slots`,
    ctx.user.id,
  ).first<{ slots: number }>();
  return row?.slots ?? 0;
}

export async function saveWidgetSlot(ctx: Context, saved: WidgetSlot) {
  if (saved.slot > (await usableWidgetSlots(ctx)))
    throw planLimitError({
      kind: "widgets",
      message: "この表示枠は、今のプランでは使えません",
      plan: await readPlan(ctx.env, ctx.user.id),
      owner: true,
    });
  // Memos are personal, so a memo widget never keeps a project or task filters.
  const input: WidgetSlot =
    saved.kind === "notes"
      ? {
          ...saved,
          projectId: null,
          assignee: "me",
          period: "all",
          priority: "all",
          sort: "updated",
        }
      : { ...saved, addButton: false };
  if (input.projectId) await member(ctx, input.projectId);
  await sql(
    ctx,
    "INSERT INTO widget_slots(user_id,slot,kind,project_id,assignee,period,priority,sort,name,add_button,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,slot) DO UPDATE SET kind=excluded.kind,project_id=excluded.project_id,assignee=excluded.assignee,period=excluded.period,priority=excluded.priority,sort=excluded.sort,name=excluded.name,add_button=excluded.add_button,updated_at=excluded.updated_at",
    ctx.user.id,
    input.slot,
    input.kind,
    input.projectId,
    input.assignee,
    input.period,
    input.priority,
    input.kind === "calendar" ? "due" : input.sort,
    input.name,
    input.addButton ? 1 : 0,
    new Date().toISOString(),
  ).run();
  return { success: true };
}

// The widget scrolls, so it receives up to this many tasks.
const widgetTaskLimit = 50;
// A calendar only counts days, so its list stays short.
const calendarTaskLimit = 20;
const widgetOrder = {
  due: "CASE WHEN t.due_date IS NULL AND t.due_at IS NULL THEN 1 ELSE 0 END,COALESCE(t.due_date,t.due_at),t.updated_at DESC",
  priority:
    "CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,CASE WHEN t.due_date IS NULL AND t.due_at IS NULL THEN 1 ELSE 0 END,COALESCE(t.due_date,t.due_at),t.updated_at DESC",
  updated: "t.updated_at DESC",
} as const;
// A calendar draws a bar for each task that has both a start and a deadline.
const widgetRangeLimit = 30;
export interface WidgetRange {
  id: string;
  // Tokyo dates, start before end.
  start: string;
  end: string;
  done: boolean;
}
// Tasks spanning more than one day that overlap from..to. `prefix` is the tasks table alias ("t." or "").
export async function readWidgetRanges(
  ctx: Context,
  source: string,
  prefix: string,
  scope: string[],
  values: unknown[],
  from: string,
  to: string,
): Promise<WidgetRange[]> {
  const start = `COALESCE(${prefix}start_date,substr(datetime(${prefix}start_at,'+9 hours'),1,10))`;
  const end = `COALESCE(${prefix}due_date,substr(datetime(${prefix}due_at,'+9 hours'),1,10))`;
  const found = await rows<{
    id: string;
    start: string;
    end: string;
    done: number;
  }>(
    ctx,
    `SELECT ${prefix}id AS id,${start} AS start,${end} AS end,${prefix}status='done' AS done FROM ${source} WHERE ${[...scope, `${start} IS NOT NULL`, `${end} IS NOT NULL`, `${start}<${end}`, `${start}<=?`, `${end}>=?`].join(" AND ")} ORDER BY start,end DESC,${prefix}id LIMIT ${widgetRangeLimit}`,
    ...values,
    to,
    from,
  );
  return found.map((range) => ({ ...range, done: Boolean(range.done) }));
}
// A memo widget lists the newest memos first.
const widgetNoteLimit = 50;
export interface WidgetNote {
  id: string;
  title: string;
  // The start of the body with line breaks folded into spaces.
  preview: string;
  updatedAt: string;
}
interface WidgetTask {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  dueDate: string | null;
  dueAt: string | null;
  priority: Priority;
}
// `only` limits the read to the slots that are in use; the others cost nothing.
export async function readWidgets(ctx: Context, only?: ReadonlySet<number>) {
  // Stamped before the first query: everything saved before this time is in the
  // answer. The Android widget keeps the later stamp when reads arrive out of
  // order, so a stamp taken at the end could pass an older read off as newer.
  const updatedAt = new Date().toISOString();
  const saved = (
    await rows<Omit<WidgetSlot, "addButton"> & { addButton: number }>(
      ctx,
      "SELECT slot,kind,project_id AS projectId,assignee,period,priority,sort,name,add_button AS addButton FROM widget_slots WHERE user_id=?",
      ctx.user.id,
    )
  ).map((item) => ({ ...item, addButton: Boolean(item.addButton) }));
  const today = tokyoDate();
  const todayUtc = new Date(`${today}T00:00:00Z`);
  const weekEnd = new Date(todayUtc.getTime() + 6 * 86400000)
    .toISOString()
    .slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = new Date(
    Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth() + 1, 0),
  )
    .toISOString()
    .slice(0, 10);
  const usable = await usableWidgetSlots(ctx);
  const result = [];
  for (let slot = 1; slot <= 4; slot++) {
    if (only && !only.has(slot)) continue;
    const locked = slot > usable;
    const config: WidgetSlot = saved.find((item) => item.slot === slot) ?? {
      slot,
      kind: slot === 1 ? "mine" : slot === 2 ? "calendar" : "project",
      projectId: null,
      assignee: "me",
      period: slot === 2 ? "month" : "week",
      priority: "all",
      sort: "due",
      name: null,
      addButton: false,
    };
    // A locked slot reads nothing, so it needs no access to its saved project.
    const membership =
      config.projectId && !locked
        ? await sql(
            ctx,
            "SELECT p.name,p.color FROM projects p JOIN project_members m ON m.project_id=p.id WHERE p.id=? AND m.user_id=?",
            config.projectId,
            ctx.user.id,
          ).first<{ name: string; color: string }>()
        : null;
    // A revoked project never contributes tasks or metadata to the widget response.
    const accessible = locked || !config.projectId || Boolean(membership);
    const readable = accessible && !locked;
    const values: unknown[] = [ctx.user.id];
    // Calendars keep completed tasks on their dates, like the app's calendar views.
    const filters = config.kind === "calendar" ? [] : ["t.status!='done'"];
    if (config.projectId) {
      filters.push("t.project_id=?");
      values.push(config.projectId);
    }
    const assignee = config.kind === "mine" ? "me" : config.assignee;
    if (assignee === "me") {
      filters.push("t.assignee_id=?");
      values.push(ctx.user.id);
    } else if (assignee === "unassigned") filters.push("t.assignee_id IS NULL");
    if (config.priority !== "all") {
      filters.push("t.priority=?");
      values.push(config.priority);
    }
    // Bars cover the month whatever the deadline period, like month navigation.
    const scope = [...filters];
    const scopeValues = [...values];
    if (config.period === "none")
      filters.push("t.due_date IS NULL AND t.due_at IS NULL");
    else if (config.period !== "all") {
      const due =
        "COALESCE(t.due_date,substr(datetime(t.due_at,'+9 hours'),1,10))";
      filters.push(`${due} BETWEEN ? AND ?`);
      values.push(
        config.kind === "calendar" && config.period === "month"
          ? monthStart
          : today,
        config.period === "today"
          ? today
          : config.period === "week"
            ? weekEnd
            : monthEnd,
      );
    }
    if (config.kind === "calendar")
      filters.push("(t.due_date IS NOT NULL OR t.due_at IS NOT NULL)");
    const dueDay =
      "COALESCE(t.due_date,substr(datetime(t.due_at,'+9 hours'),1,10))";
    const order = widgetOrder[config.kind === "calendar" ? "due" : config.sort];
    const notesKind = config.kind === "notes";
    const tasks =
      readable && !notesKind
        ? await rows<WidgetTask>(
            ctx,
            `SELECT t.id,t.title,t.project_id AS projectId,p.name AS projectName,p.color AS projectColor,t.due_date AS dueDate,t.due_at AS dueAt,t.priority FROM tasks t JOIN projects p ON p.id=t.project_id JOIN project_members m ON m.project_id=t.project_id AND m.user_id=? WHERE ${filters.join(" AND ")} ORDER BY ${order} LIMIT ${config.kind === "calendar" ? calendarTaskLimit : widgetTaskLimit}`,
            ...values,
          )
        : [];
    const days =
      readable && config.kind === "calendar"
        ? await rows<{ date: string; count: number }>(
            ctx,
            `SELECT ${dueDay} AS date,COUNT(*) AS count FROM tasks t JOIN project_members m ON m.project_id=t.project_id AND m.user_id=? WHERE ${filters.join(" AND ")} AND ${dueDay} BETWEEN ? AND ? GROUP BY ${dueDay}`,
            ...values,
            monthStart,
            monthEnd,
          )
        : [];
    const ranges =
      readable && config.kind === "calendar"
        ? await readWidgetRanges(
            ctx,
            "tasks t JOIN project_members m ON m.project_id=t.project_id AND m.user_id=?",
            "t.",
            scope,
            scopeValues,
            monthStart,
            monthEnd,
          )
        : [];
    // Personal memos belong to the user alone, never to a project they might lose.
    const notes =
      notesKind && !locked
        ? await rows<WidgetNote>(
            ctx,
            `SELECT id,title,trim(replace(replace(substr(body,1,120),char(13),' '),char(10),' ')) AS preview,updated_at AS updatedAt FROM personal_notes WHERE user_id=? ORDER BY updated_at DESC,id DESC LIMIT ${widgetNoteLimit}`,
            ctx.user.id,
          )
        : [];
    result.push({
      slot,
      kind: config.kind,
      projectId: accessible ? config.projectId : null,
      assignee: config.assignee,
      period: config.period,
      priority: config.priority,
      sort: config.sort,
      name: config.name,
      addButton: locked ? false : config.addButton,
      locked,
      title: locked
        ? "プラスで使えます"
        : config.name
          ? config.name
          : config.kind === "project"
            ? config.projectId
              ? (membership?.name ?? "プロジェクトを選択")
              : "すべてのプロジェクト"
            : config.kind === "calendar"
              ? "カレンダー"
              : notesKind
                ? "メモ"
                : "自分のタスク",
      color: membership?.color ?? "#62866b",
      projectName: membership?.name ?? null,
      accessRevoked: !accessible,
      tasks,
      days,
      ranges,
      notes,
    });
  }
  // The month the calendars were counted for, whatever day it is on arrival.
  return { updatedAt, month: today.slice(0, 7), slots: result };
}
