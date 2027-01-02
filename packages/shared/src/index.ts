import { z } from "zod";

export {
  AuthFlow,
  AuthRequestError,
  type AuthState,
  authConfigSchema,
  authErrorMessage,
  confirmationSchema,
  TURNSTILE_HEADER,
  TURNSTILE_TOKEN_MAX_LENGTH,
} from "./auth-flow";

import {
  categoryFilter,
  categoryNameSchema,
  MAX_FILTER_CATEGORIES,
  MAX_TASK_CATEGORIES,
  type TaskCategory,
} from "./categories";
import { CONTACT_EMAIL } from "./contact";
import { EMOJIS, emojiSchema, STARTER_EMOJIS } from "./emojis";
import {
  type RecurrenceRule,
  recurrenceDates,
  recurrenceRuleSchema,
} from "./recurrence";

export * from "./account-deletion";
export * from "./categories";
export * from "./contact";
export * from "./emojis";

// Shown when a suspended account tries to sign in or use a leftover session.
export const SUSPENDED_MESSAGE = `このアカウントは利用停止中です。お問い合わせ: ${CONTACT_EMAIL}`;
// The sign-in refusal carries this code so the login screen can tell it apart.
export const ACCOUNT_SUSPENDED_CODE = "ACCOUNT_SUSPENDED";
export {
  calendarDateGrid,
  shiftCalendarMonth,
  validDateOnly,
} from "./calendar-date";
export { calendarTaskRange, shiftTaskPeriod } from "./calendar-period";
export * from "./friends";
export {
  type CalendarSettings,
  calendarSettingsSchema,
  GOOGLE_CALENDAR_SCOPES,
  type GoogleCalendarStatus,
  googleTaskEvent,
} from "./google-calendar";
export * from "./guide";
export * from "./holidays";
export * from "./mentions";
export * from "./notes";
export * from "./plans";
export * from "./recurrence";
export * from "./reorder";
export { formatStorageBytes } from "./storage";
export { timelineDays, timelineRange, timelineSpan } from "./timeline";

export const statusSchema = z.enum(["todo", "in_progress", "done"]);
export const prioritySchema = z.enum([
  "none",
  "low",
  "medium",
  "high",
  "urgent",
]);
export type Status = z.infer<typeof statusSchema>;
export type Priority = z.infer<typeof prioritySchema>;
export const STATUS_LABELS: Record<Status, string> = {
  todo: "未着手",
  in_progress: "進行中",
  done: "完了",
};
export const PRIORITY_LABELS: Record<Priority, string> = {
  none: "未設定",
  low: "低",
  medium: "中",
  high: "高",
  urgent: "緊急",
};
export const PRIORITY_ORDER: Record<Priority, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};
export const PROJECT_COLORS = [
  "#62866b",
  "#c27b61",
  "#6686b0",
  "#a180ad",
  "#bf9c50",
  "#698e94",
];
export const idSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/);
export const categoryFieldsSchema = z.object({
  name: categoryNameSchema,
  emoji: emojiSchema,
  color: z.enum(PROJECT_COLORS),
});
export type CategoryFields = z.infer<typeof categoryFieldsSchema>;
/** An emoji and a color for a new category, unlike the project's others as far as there are any left. */
export function newCategoryLook(
  used: readonly Pick<TaskCategory, "emoji" | "color">[],
): Pick<CategoryFields, "emoji" | "color"> {
  const emojis = new Set(used.map((category) => category.emoji));
  const count = (color: string) =>
    used.filter((category) => category.color === color).length;
  return {
    emoji:
      [...STARTER_EMOJIS, ...EMOJIS].find((emoji) => !emojis.has(emoji)) ??
      STARTER_EMOJIS[0],
    color: [...PROJECT_COLORS].sort((a, b) => count(a) - count(b))[0],
  };
}
export const uniqueSelections = <T extends z.ZodType>(
  schema: T,
  maximum: number,
) =>
  z
    .array(schema)
    .max(maximum)
    .refine(
      (values) => new Set(values).size === values.length,
      "選択項目が重複しています",
    );
export const taskCategoryIdsSchema = uniqueSelections(
  idSchema,
  MAX_TASK_CATEGORIES,
);
export const operationSchema = z.object({ operationId: z.uuid() });
export const REPORT_REASONS = [
  "spam",
  "harassment",
  "inappropriate",
  "other",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  spam: "スパム",
  harassment: "嫌がらせ・いじめ",
  inappropriate: "性的・暴力的など不適切な内容",
  other: "その他",
};
export type AccountDeletionPlan = {
  // The service owner's account (OWNER_EMAIL) cannot be deleted.
  blocked: boolean;
  // Hosted projects with other members: each needs a transfer or delete decision.
  shared: {
    projectId: string;
    name: string;
    members: { id: string; name: string }[];
  }[];
  // Hosted projects with no other member: deleted with the account.
  solo: { projectId: string; name: string }[];
  // Where a Plus in force was bought. Absent without a purchase, and from
  // servers that do not send it yet.
  billing?: import("./plans").BillingStore;
};
export const accountDeletionInput = z
  .object({
    decisions: z
      .array(
        z.discriminatedUnion("action", [
          z
            .object({
              projectId: idSchema,
              action: z.literal("transfer"),
              userId: idSchema,
            })
            .strict(),
          // memberIds: the other members shown when deleting was chosen. A
          // project whose members changed since then is not deleted.
          z
            .object({
              projectId: idSchema,
              action: z.literal("delete"),
              memberIds: z.array(idSchema).max(1000),
            })
            .strict(),
        ]),
      )
      .max(500),
    confirmation: z.string().max(100),
    operationId: z.uuid(),
  })
  .strict();
export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const date = new Date(`${v}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v
    );
  }, "有効な日付を指定してください");
export const taskFieldsSchema = z
  .object({
    title: z.string().trim().min(1, "タイトルを入力してください").max(200),
    description: z.string().max(10000).default(""),
    status: statusSchema.default("todo"),
    priority: prioritySchema.default("none"),
    assigneeId: idSchema.nullable().default(null),
    // Older clients omit both fields. Updates preserve the saved start in that case.
    startDate: dateOnlySchema.nullable().optional(),
    startAt: z.iso.datetime({ offset: true }).nullable().optional(),
    dueDate: dateOnlySchema.nullable().default(null),
    dueAt: z.iso.datetime({ offset: true }).nullable().default(null),
    attachmentIds: z.array(idSchema).max(5).default([]),
    // Older clients omit it. Updates keep the saved categories in that case.
    categoryIds: taskCategoryIdsSchema.optional(),
  })
  .refine(
    (v) => !(v.dueDate && v.dueAt),
    "期限は日付か日時のどちらかを指定してください",
  )
  .refine(
    (v) => (v.startDate === undefined) === (v.startAt === undefined),
    "開始日と開始日時の指定を確認してください",
  )
  .refine(
    (v) => !(v.startDate && v.startAt),
    "開始は日付か日時のどちらかを指定してください",
  )
  .refine((v) => {
    const start =
      v.startAt ?? (v.startDate ? `${v.startDate}T00:00:00+09:00` : null);
    // A date-only deadline includes the entire day in Japan.
    const end =
      v.dueAt ?? (v.dueDate ? `${v.dueDate}T23:59:59.999+09:00` : null);
    return !start || !end || Date.parse(start) <= Date.parse(end);
  }, "期限は開始以降の日付・日時を指定してください");
export type TaskFields = z.infer<typeof taskFieldsSchema>;
export const taskCreationSchema = taskFieldsSchema
  .safeExtend({
    recurrence: recurrenceRuleSchema.nullable().optional(),
    completionNotificationsEnabled: z.boolean().optional(),
  })
  .refine(
    (fields) =>
      !fields.recurrence ||
      Boolean(recurrenceDates(fields, fields.recurrence, 1)),
    "定期タスクには有効な期限と次回の期限を指定してください",
  );
export type TaskCreationFields = z.infer<typeof taskCreationSchema>;
// A new task saved before it is finished. It keeps what the form holds, even
// when it would not pass as a task yet (no title, half a deadline). Dates are
// "YYYY-MM-DD" and times "HH:mm" in Japan time, or "" when not set.
// Attachments are not kept: unlinked uploads are removed after a day.
export const TASK_DRAFT_LIMIT = 50;
// "" or a date that exists on the calendar, like a task's dates.
const draftDateSchema = z
  .string()
  .refine(
    (v) => v === "" || dateOnlySchema.safeParse(v).success,
    "有効な日付を指定してください",
  );
const draftTimeSchema = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/);
export const taskDraftFieldsSchema = z
  .object({
    title: z.string().max(200).default(""),
    description: z.string().max(10000).default(""),
    status: statusSchema.default("todo"),
    priority: prioritySchema.default("none"),
    assigneeId: idSchema.nullable().default(null),
    startDate: draftDateSchema.default(""),
    startTime: draftTimeSchema.default(""),
    dueDate: draftDateSchema.default(""),
    dueTime: draftTimeSchema.default(""),
    recurrence: recurrenceRuleSchema.nullable().default(null),
    completionNotificationsEnabled: z.boolean().nullable().default(null),
    // Older clients omit it. Updates keep the saved categories in that case.
    categoryIds: taskCategoryIdsSchema.optional(),
  })
  .strict()
  .refine(
    (fields) =>
      (!fields.startTime || fields.startDate) &&
      (!fields.dueTime || fields.dueDate),
    "時刻は日付と一緒に指定してください",
  );
export type TaskDraftFields = z.infer<typeof taskDraftFieldsSchema>;
export interface TaskDraft {
  id: string;
  projectId: string | null;
  fields: TaskDraftFields;
  version: number;
  createdAt: string;
  updatedAt: string;
}
// The form's current values as draft fields. A half-typed date or time is
// dropped rather than failing the save: the draft keeps everything else.
// Cuts to at most `limit` UTF-16 units without splitting a character in two:
// half of a surrogate pair would not be valid JSON text in the database.
function cutText(text: string, limit: number) {
  const cut = text.slice(0, limit);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
export function taskDraftFields(form: {
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  startDate: string;
  startTime: string;
  dueDate: string;
  dueTime: string;
  recurrence: RecurrenceRule | null;
  completionNotificationsEnabled?: boolean | null;
  categoryIds?: string[];
}): TaskDraftFields {
  const date = (value: string) =>
    draftDateSchema.safeParse(value).success ? value : "";
  const time = (value: string) =>
    draftTimeSchema.safeParse(value).success ? value : "";
  return {
    title: cutText(form.title, 200),
    description: cutText(form.description, 10000),
    status: form.status,
    priority: form.priority,
    assigneeId: form.assigneeId,
    startDate: date(form.startDate),
    startTime: date(form.startDate) ? time(form.startTime) : "",
    dueDate: date(form.dueDate),
    dueTime: date(form.dueDate) ? time(form.dueTime) : "",
    recurrence: recurrenceRuleSchema.safeParse(form.recurrence).success
      ? form.recurrence
      : null,
    completionNotificationsEnabled: form.completionNotificationsEnabled ?? null,
    ...(form.categoryIds ? { categoryIds: form.categoryIds } : {}),
  };
}
// The answer to an operation ID already used for another request.
export const OPERATION_REUSED_MESSAGE = "操作IDが別の更新に使用されています";
// What a client does when saving a draft fails, so nothing typed is lost:
// - "fallback": the draft it updates was changed or deleted elsewhere; keep
//   the input as a new draft instead.
// - "retry": a resent creation replayed a draft deleted since; the same
//   operation would replay it again, so save once more under a new one.
// - "fail": anything else; show the error.
export type DraftSaveFailure = "fallback" | "retry" | "fail";
export function draftSaveFailure(
  cause: unknown,
  updating: boolean,
): DraftSaveFailure {
  if (typeof cause !== "object" || cause === null || !("code" in cause))
    return "fail";
  if ("message" in cause && cause.message === OPERATION_REUSED_MESSAGE)
    return "fail";
  if (updating)
    return cause.code === "CONFLICT" || cause.code === "NOT_FOUND"
      ? "fallback"
      : "fail";
  return cause.code === "NOT_FOUND" ? "retry" : "fail";
}
// Whether two repeat settings are the same, whatever order their keys are in.
export function sameRecurrence(
  a: RecurrenceRule | null,
  b: RecurrenceRule | null,
) {
  if (!a || !b) return a === b;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every(
    (key) =>
      JSON.stringify(a[key as keyof RecurrenceRule]) ===
      JSON.stringify(b[key as keyof RecurrenceRule]),
  );
}
// The server's answer for a draft that is not (or no longer) there.
export function isNotFoundError(cause: unknown) {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "NOT_FOUND"
  );
}
// One version of one draft, to remember which version was found stale.
export function taskDraftVersionKey(draft: { id: string; version: number }) {
  return `${draft.id}:${draft.version}`;
}
// --- Saving a draft without losing input (used by the web and the phone) ---
// An operation kept for one input, so a resent save replays instead of
// running twice; a different input gets a new one.
export interface DraftPendingOperation {
  value: string;
  id: string;
}
function draftOperationFor(
  previous: DraftPendingOperation | null,
  value: unknown,
  createId: () => string,
): DraftPendingOperation {
  const serialized = JSON.stringify(value);
  return previous?.value === serialized
    ? previous
    : { value: serialized, id: createId() };
}

// Saving a draft so that nothing typed is lost, whatever happened elsewhere:
// - The draft it updates was changed or deleted on another device: the input
//   is kept as a new draft ("separate").
// - A resent save replayed a draft deleted since: it is saved once more under
//   a new operation.
// - A failed save resent unchanged reuses its operation, so it never makes a
//   second draft; the version found stale is remembered, so a retry goes
//   straight to keeping the input as a new draft.

export interface DraftSaveInput<F> {
  id?: string;
  version?: number;
  projectId: string | null;
  fields: F;
}

// What survives between tries, held by the screen (React refs fit).
export interface DraftSaveMemory {
  pending: { current: DraftPendingOperation | null };
  fallback: { current: DraftPendingOperation | null };
  stale: { current: string | null };
}

export async function saveDraftKeepingInput<
  F,
  T extends { id: string; version: number },
>({
  input,
  record,
  memory,
  save,
  newId,
}: {
  input: DraftSaveInput<F>;
  // The draft this form continues, if any.
  record: { id: string; version: number } | null;
  memory: DraftSaveMemory;
  save: (request: DraftSaveInput<F> & { operationId: string }) => Promise<T>;
  newId: () => string;
}): Promise<{ saved: T; separate: boolean }> {
  const { id: _id, version: _version, ...fresh } = input;
  // Keeps the input as a new draft, under its own operation.
  const saveFresh = async () => {
    memory.fallback.current = draftOperationFor(
      memory.fallback.current,
      fresh,
      newId,
    );
    let saved: T;
    try {
      saved = await save({
        ...fresh,
        operationId: memory.fallback.current.id,
      });
    } catch (cause) {
      if (draftSaveFailure(cause, false) !== "retry") throw cause;
      memory.fallback.current = draftOperationFor(null, fresh, newId);
      saved = await save({
        ...fresh,
        operationId: memory.fallback.current.id,
      });
    }
    memory.fallback.current = null;
    memory.stale.current = null;
    memory.pending.current = null;
    return { saved, separate: true };
  };
  if (record && memory.stale.current === taskDraftVersionKey(record))
    // Already known to be changed elsewhere: no need to ask again.
    return saveFresh();
  memory.pending.current = draftOperationFor(
    memory.pending.current,
    input,
    newId,
  );
  try {
    const saved = await save({
      ...input,
      operationId: memory.pending.current.id,
    });
    memory.pending.current = null;
    return { saved, separate: false };
  } catch (cause) {
    const failure = draftSaveFailure(cause, Boolean(record));
    if (failure === "fail") throw cause;
    if (failure === "retry") {
      memory.pending.current = draftOperationFor(null, input, newId);
      const saved = await save({
        ...input,
        operationId: memory.pending.current.id,
      });
      memory.pending.current = null;
      return { saved, separate: false };
    }
    if (record) memory.stale.current = taskDraftVersionKey(record);
    return saveFresh();
  }
}
export function taskDraftLabel(
  fields: Pick<TaskDraftFields, "title" | "description">,
) {
  const title = fields.title.trim();
  if (title) return title;
  const first = fields.description.trim().split("\n")[0];
  const line = first ? cutText(first, 40) : "";
  return line ? `（無題）${line}` : "（無題の下書き）";
}
// What can be changed on a saved recurring task: the content of the tasks it
// adds and how many days ahead it adds them. The deadline and the interval
// stay, because each added task is numbered by its place in that schedule.
export const recurringTaskEditSchema = z.object({
  title: z.string().trim().min(1, "タイトルを入力してください").max(200),
  description: z.string().max(10000),
  priority: prioritySchema,
  assigneeId: idSchema.nullable(),
  advanceDays: z
    .number({ error: "追加する日を整数で入力してください" })
    .int("追加する日を整数で入力してください")
    .min(0, "追加日は0〜365日前で指定してください")
    .max(365, "追加日は0〜365日前で指定してください"),
  // Older clients omit it and keep the saved categories.
  categoryIds: taskCategoryIdsSchema.optional(),
});
export type RecurringTaskEdit = z.infer<typeof recurringTaskEditSchema>;
export interface RecurringTask {
  id: string;
  projectId: string;
  creatorId: string;
  template: TaskFields;
  rule: RecurrenceRule;
  active: boolean;
  canRun: boolean;
  nextOccurrence: number;
  nextAddDate: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
// "none" selects tasks without a deadline.
const periodSchema = z.enum(["today", "week", "overdue", "none"]);
const assigneeSelectionSchema = z.union([
  z.enum(["me", "unassigned"]),
  z.string().regex(/^user:[\w-]{1,100}$/),
]);
// The card view was retired. Saved layouts and older apps may still send it, so
// read it as a list. Its personal task order is dropped as an unknown key.
const viewTypeSchema = z
  .enum(["list", "calendar", "board", "cards", "timeline"])
  .transform((type) => (type === "cards" ? "list" : type));
export const viewSchema = z.object({
  id: idSchema,
  title: z.string().trim().min(1).max(80),
  type: viewTypeSchema,
  width: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  projectId: idSchema.nullable().default(null),
  status: z.union([statusSchema, z.literal("all")]).default("all"),
  assignee: z.enum(["all", "me", "unassigned"]).default("all"),
  priority: z.union([prioritySchema, z.literal("all")]).default("all"),
  sort: z.enum(["due", "priority", "updated"]).default("due"),
  period: z.enum(["all", "today", "week", "overdue"]).default("all"),
  // Optional arrays preserve older saved layouts. An empty array means all.
  projectIds: uniqueSelections(idSchema, 32).optional(),
  statuses: uniqueSelections(statusSchema, 3).optional(),
  assignees: uniqueSelections(assigneeSelectionSchema, 32).optional(),
  priorities: uniqueSelections(prioritySchema, 5).optional(),
  periods: uniqueSelections(periodSchema, 4).optional(),
  // Category IDs and NO_CATEGORY; see categoryFilter for what they select.
  // Saving a view without it keeps the saved ones: send [] for all tasks.
  categoryIds: uniqueSelections(idSchema, MAX_FILTER_CATEGORIES).optional(),
});
export const SUMMARY_CARD_IDS = [
  "all",
  "today",
  "upcoming",
  "overdue",
  "completed",
  "todo",
  "in_progress",
] as const;
// Older installed apps still request the former progress card. Keep its wire
// key readable, but never offer it in the current card picker.
export const SUMMARY_CARD_COMPAT_IDS = [
  ...SUMMARY_CARD_IDS,
  "progress",
] as const;
export type SummaryCard = (typeof SUMMARY_CARD_COMPAT_IDS)[number];
export const DEFAULT_SUMMARY_CARDS: SummaryCard[] = [
  "all",
  "today",
  "completed",
  "todo",
  "in_progress",
];
export function normalizeSummaryCards(cards: readonly SummaryCard[]) {
  return [
    ...new Set(
      cards.flatMap((card): SummaryCard[] =>
        card === "progress" ? ["todo", "in_progress"] : [card],
      ),
    ),
  ];
}
export function legacySummaryCards(cards: readonly SummaryCard[]) {
  return [
    ...new Set(
      cards.map((card) =>
        card === "todo" || card === "in_progress" ? "progress" : card,
      ),
    ),
  ];
}
export function mergeLegacySummaryCards(
  cards: readonly SummaryCard[],
  previous: readonly SummaryCard[],
) {
  // Saving a theme/view from an old app must not erase the new card choices or
  // collapse status cards that the user has arranged in different positions.
  if (JSON.stringify(cards) === JSON.stringify(legacySummaryCards(previous)))
    return [...previous];
  const statuses = previous.filter(
    (card) => card === "todo" || card === "in_progress",
  );
  return normalizeSummaryCards(
    cards.flatMap((card) =>
      card === "progress"
        ? statuses.length
          ? statuses
          : (["todo", "in_progress"] as SummaryCard[])
        : [card],
    ),
  );
}
export const summaryCardsSchema = z
  .array(z.enum(SUMMARY_CARD_COMPAT_IDS))
  .max(SUMMARY_CARD_COMPAT_IDS.length)
  .refine(
    (cards) => new Set(cards).size === cards.length,
    "カードが重複しています",
  );
export const completedTaskVisibilitySchema = z.enum([
  "keep",
  "immediate",
  "7_days",
  "1_month",
  "3_months",
]);
export type CompletedTaskVisibility = z.infer<
  typeof completedTaskVisibilitySchema
>;
export const layoutPlatformSchema = z.enum(["web", "mobile"]);
export type LayoutPlatform = z.infer<typeof layoutPlatformSchema>;
// First-run guides whose closing is recorded per person and platform.
export const guideNameSchema = z.literal("welcome");
export type GuideName = z.infer<typeof guideNameSchema>;
export const layoutSaveSchema = z
  .object({
    views: z.array(viewSchema).min(1).max(12),
    theme: z.enum(["light", "dark", "system"]).default("system"),
    summaryCards: summaryCardsSchema.optional(),
    completedTaskVisibility: completedTaskVisibilitySchema.optional(),
  })
  .refine(
    (v) => new Set(v.views.map((view) => view.id)).size === v.views.length,
    "ビューIDが重複しています",
  );
// Replace the retired card in place while keeping personal order/visibility.
// Omitted personal preferences are preserved when older clients save views/theme.
export const layoutSchema = layoutSaveSchema.transform((layout) => ({
  ...layout,
  summaryCards: normalizeSummaryCards(
    layout.summaryCards ?? DEFAULT_SUMMARY_CARDS,
  ),
  completedTaskVisibility: layout.completedTaskVisibility ?? "keep",
}));
export type ViewConfig = z.infer<typeof viewSchema>;
export function viewSelections(view: ViewConfig) {
  return {
    projectIds: view.projectIds ?? (view.projectId ? [view.projectId] : []),
    statuses: view.statuses ?? (view.status === "all" ? [] : [view.status]),
    assignees:
      view.assignees ?? (view.assignee === "all" ? [] : [view.assignee]),
    priorities:
      view.priorities ?? (view.priority === "all" ? [] : [view.priority]),
    periods: view.periods ?? (view.period === "all" ? [] : [view.period]),
    categoryIds: view.categoryIds ?? [],
  };
}
export function statusesForBoard(view: ViewConfig): Status[] {
  const selected = viewSelections(view).statuses;
  return (Object.keys(STATUS_LABELS) as Status[]).filter(
    (status) => !selected.length || selected.includes(status),
  );
}
export type ViewScope = { projectId?: string | null; mine?: boolean };
// Page constraints take precedence over filters hidden by that page. Keep the
// stored view intact so its Home filters remain available when switching back.
export function viewForScope(view: ViewConfig, scope: ViewScope): ViewConfig {
  if (!scope.projectId && !scope.mine) return view;
  return {
    ...view,
    ...(scope.projectId
      ? { projectId: scope.projectId, projectIds: [scope.projectId] }
      : {}),
    ...(scope.mine ? { assignee: "me" as const, assignees: ["me"] } : {}),
  };
}
export type Layout = z.infer<typeof layoutSchema>;
export type LayoutSave = z.infer<typeof layoutSaveSchema>;
export const DEFAULT_LAYOUT: Layout = {
  theme: "system",
  summaryCards: [...DEFAULT_SUMMARY_CARDS],
  completedTaskVisibility: "keep",
  views: [
    {
      id: "view-list",
      title: "タスク一覧",
      type: "list",
      width: 2,
      projectId: null,
      status: "all",
      assignee: "all",
      priority: "all",
      sort: "due",
      period: "all",
    },
    {
      id: "view-calendar",
      title: "カレンダー",
      type: "calendar",
      width: 1,
      projectId: null,
      status: "all",
      assignee: "all",
      priority: "all",
      sort: "due",
      period: "all",
    },
    {
      id: "view-board",
      title: "進行状況",
      type: "board",
      width: 3,
      projectId: null,
      status: "all",
      assignee: "all",
      priority: "all",
      sort: "due",
      period: "all",
    },
  ],
};
export interface Person {
  id: string;
  name: string;
  email: string;
  image: string | null;
}
export * from "./profile";
export interface Project {
  id: string;
  workspaceId: string;
  hostId?: string | null;
  name: string;
  description: string;
  color: string;
  emoji?: string | null;
  role: "admin" | "member";
  createdAt: string;
  completionNotificationsEnabled?: boolean;
}
export function isProjectHost(project: Project, userId: string): boolean {
  // Older offline snapshots lack this field. Editing still requires online
  // authorization, and new server snapshots always provide the host identity.
  return project.hostId === undefined
    ? project.role === "admin"
    : project.hostId === userId;
}
export interface Task extends Omit<TaskFields, "attachmentIds"> {
  id: string;
  projectId: string;
  version: number;
  sourceMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  recurringTaskId?: string | null;
  recurringOccurrence?: number | null;
}
export interface Message {
  id: string;
  projectId: string;
  authorId: string;
  body: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  sequence?: number;
  taskId: string | null;
  mentions: string[];
}
export interface ThreadMessage extends Message {
  threadRootId: string;
  replyCount: number;
  lastReplyAt: string | null;
}
export interface ChatPage {
  messages: ThreadMessage[];
  attachments: Attachment[];
  nextBefore: number | null;
}
export interface ChatThreadPage extends ChatPage {
  root: ThreadMessage;
}
export interface Attachment {
  id: string;
  projectId: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  targetType: "task" | "message";
  targetId: string;
}
export interface Notification {
  id: string;
  projectId: string;
  kind: "assignment" | "mention" | "due" | "completion" | "host" | "retention";
  taskId: string | null;
  messageId: string | null;
  title: string;
  readAt: string | null;
  createdAt: string;
}
export interface Snapshot {
  user: Person;
  profile?: import("./profile").UserProfile;
  workspace: { id: string; name: string } | null;
  projects: Project[];
  // Of every project, each in its order. Missing from an older server or cache.
  categories?: TaskCategory[];
  people: (Person & { projectId: string; role: string })[];
  friendUserIds?: string[];
  blockedUserIds?: string[];
  tasks: Task[];
  messages: Message[];
  attachments: Attachment[];
  notifications: Notification[];
  layout: Layout;
  layoutVersion: number;
  serverTime: string;
  local: boolean;
  truncated: boolean;
  completedTasksTruncated?: boolean;
  taskSummaries?: TaskSummaries;
  chatStates?: Record<string, ChatReadState>;
  // Whether each first-run guide was closed on the requested platform.
  // Missing (older server or cache) means the guide is not shown.
  guides?: { welcome: boolean };
  // The user's own plan. Missing while the plan limits are switched off (and
  // from an older server or cache).
  plan?: import("./plans").Plan;
}

export interface ChatReadState {
  unread: number;
  lastReadSequence: number;
  latestSequence: number;
}

export type TaskSummary = Record<SummaryCard, number>;
export const TASK_SUMMARY_PAGE_SIZE = 50;
export interface TaskSummaries {
  all: TaskSummary;
  mine: TaskSummary;
  projects: Record<string, { all: TaskSummary; mine: TaskSummary }>;
}

export const COMPLETED_HISTORY_PAGE_SIZE = 50;

export function completedTaskExpiresAt(
  task: Pick<Task, "completedAt" | "updatedAt">,
): string | null {
  const completed = Date.parse(task.completedAt ?? task.updatedAt);
  if (!Number.isFinite(completed)) return null;
  const japanOffset = 9 * 3600000;
  const date = new Date(completed + japanOffset);
  const day = date.getUTCDate();
  const year = date.getUTCFullYear() + 1;
  const month = date.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  date.setUTCDate(1);
  date.setUTCFullYear(year);
  date.setUTCDate(Math.min(day, lastDay));
  return new Date(date.getTime() - japanOffset).toISOString();
}
export const CACHE_TTL = 24 * 60 * 60 * 1000;
export const MAX_FILE_SIZE = 20 * 1024 * 1024;
export const ATTACHMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const UNUSED_ATTACHMENT_RETENTION_MS = 24 * 60 * 60 * 1000;
export const ALLOWED_MIMES: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "application/pdf": ["pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
    "docx",
  ],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [
    "pptx",
  ],
};
// 説明が空白だけのタスクは「説明あり」として扱わない。
export function hasDescription(task: { description?: string | null }) {
  return Boolean(task.description?.trim());
}
export function tokyoDate(value: Date | string = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}
export function deadline(task: Pick<Task, "dueDate" | "dueAt">): string | null {
  return task.dueDate ?? (task.dueAt ? tokyoDate(task.dueAt) : null);
}
export function isTaskVisible(
  task: Pick<Task, "status" | "completedAt" | "updatedAt">,
  visibility: CompletedTaskVisibility = "keep",
  now = new Date(),
): boolean {
  if (task.status !== "done" || visibility === "keep") return true;
  if (visibility === "immediate") return false;
  // Legacy completed tasks may not have a completion timestamp yet. Never hide
  // a task when its age cannot be established from a valid timestamp.
  const completedAt = Date.parse(task.completedAt ?? task.updatedAt);
  if (!Number.isFinite(completedAt) || !Number.isFinite(now.getTime()))
    return true;
  let hideAt = completedAt + 7 * 86400000;
  if (visibility === "1_month" || visibility === "3_months") {
    // Calendar months in Japan, retaining the time and clamping month-end dates.
    // UTC setters on the shifted date make this independent of the device zone.
    const japanOffset = 9 * 3600000;
    const date = new Date(completedAt + japanOffset);
    const day = date.getUTCDate();
    const month = date.getUTCMonth() + (visibility === "1_month" ? 1 : 3);
    const lastDay = new Date(
      Date.UTC(date.getUTCFullYear(), month + 1, 0),
    ).getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(month);
    date.setUTCDate(Math.min(day, lastDay));
    hideAt = date.getTime() - japanOffset;
  }
  return now.getTime() < hideAt;
}
export function summarizeTasks(
  tasks: Task[],
  now = new Date(),
): Record<SummaryCard, number> {
  const today = tokyoDate(now);
  const thirdDay = tokyoDate(new Date(now.getTime() + 3 * 86400000));
  const result = {
    all: tasks.length,
    today: 0,
    upcoming: 0,
    overdue: 0,
    completed: 0,
    todo: 0,
    in_progress: 0,
    progress: 0,
  };
  for (const task of tasks) {
    if (task.status === "done") {
      result.completed++;
      continue;
    }
    result[task.status]++;
    const due = deadline(task);
    if (!due) continue;
    if (due === today) result.today++;
    if (due > today && due <= thirdDay) result.upcoming++;
    if (task.dueAt ? Date.parse(task.dueAt) < now.getTime() : due < today)
      result.overdue++;
  }
  result.progress = result.all
    ? Math.round((result.completed / result.all) * 100)
    : 0;
  return result;
}
export function reminderTime(
  task: Pick<Task, "dueDate" | "dueAt">,
): string | null {
  return task.dueAt
    ? new Date(task.dueAt).toISOString()
    : task.dueDate
      ? new Date(`${task.dueDate}T09:00:00+09:00`).toISOString()
      : null;
}
export function filterTasks(
  tasks: Task[],
  view: ViewConfig,
  userId: string,
  now = new Date(),
  // Snapshot.categories. Without them the view's categories select nothing.
  categories: readonly TaskCategory[] = [],
): Task[] {
  const today = tokyoDate(now);
  const week = tokyoDate(new Date(now.getTime() + 6 * 86400000));
  const selected = viewSelections(view);
  const category = categoryFilter(selected.categoryIds, categories);
  return tasks
    .filter((t) => {
      const due = deadline(t);
      return (
        (!selected.projectIds.length ||
          selected.projectIds.includes(t.projectId)) &&
        (!selected.statuses.length || selected.statuses.includes(t.status)) &&
        (!selected.assignees.length ||
          selected.assignees.some((assignee) =>
            assignee === "me"
              ? t.assigneeId === userId
              : assignee === "unassigned"
                ? !t.assigneeId
                : t.assigneeId === assignee.slice(5),
          )) &&
        (!selected.priorities.length ||
          selected.priorities.includes(t.priority)) &&
        (!category ||
          (category.none && !t.categoryIds?.length) ||
          t.categoryIds?.some((id) => category.ids.has(id))) &&
        (!selected.periods.length ||
          selected.periods.some((period) =>
            period === "none"
              ? !due
              : !due
                ? false
                : period === "today"
                  ? due === today
                  : period === "week"
                    ? due >= today && due <= week
                    : (t.dueAt
                        ? Date.parse(t.dueAt) < now.getTime()
                        : due < today) && t.status !== "done",
          ))
      );
    })
    .sort((a, b) =>
      view.sort === "priority"
        ? PRIORITY_ORDER[b.priority] - PRIORITY_ORDER[a.priority]
        : view.sort === "updated"
          ? b.updatedAt.localeCompare(a.updatedAt)
          : (reminderTime(a) ?? "9999").localeCompare(
              reminderTime(b) ?? "9999",
            ) || a.title.localeCompare(b.title, "ja"),
    );
}
export function safeFileName(name: string): string {
  return (
    Array.from(name, (char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 || char === "/" || char === "\\"
        ? "_"
        : char;
    })
      .slice(0, 180)
      .join("") || "file"
  );
}
export function matchesFileSignature(mime: string, bytes: Uint8Array): boolean {
  const starts = (...prefix: number[]) =>
    prefix.every((v, i) => bytes[i] === v);
  if (mime === "image/png") return starts(137, 80, 78, 71, 13, 10, 26, 10);
  if (mime === "image/jpeg") return starts(255, 216, 255);
  if (mime === "image/gif") return starts(71, 73, 70, 56);
  if (mime === "image/webp")
    return (
      starts(82, 73, 70, 70) &&
      bytes[8] === 87 &&
      bytes[9] === 69 &&
      bytes[10] === 66 &&
      bytes[11] === 80
    );
  if (mime === "application/pdf") return starts(37, 80, 68, 70, 45);
  if (mime.startsWith("application/vnd.openxmlformats"))
    return starts(80, 75, 3, 4);
  return false;
}

// 自分の投稿と消された投稿は畳まない。ブロックと通報の両方なら、ブロックを先に出す。
export function messageFoldLabel(input: {
  own: boolean;
  deleted: boolean;
  blocked: boolean;
  reported: boolean;
}): string | null {
  if (input.own || input.deleted) return null;
  if (input.blocked) return "ブロック中のユーザーの投稿";
  if (input.reported) return "通報した投稿";
  return null;
}
