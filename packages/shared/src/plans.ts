import { z } from "zod";

export type Plan = "free" | "plus";

// null means unlimited.
export const PLAN_LIMITS = {
  free: {
    projects: 3,
    members: 5,
    storageBytes: 1073741824,
    recurring: 3,
    widgets: 2,
    views: 4,
    calendar: false,
    retentionMonths: 6,
  },
  plus: {
    projects: null,
    members: 10,
    storageBytes: 10737418240,
    recurring: null,
    widgets: 4,
    views: 12,
    calendar: true,
    retentionMonths: 36,
  },
} as const;

// In one project, on every plan: also where a plan says unlimited.
export const MAX_RECURRING_PER_PROJECT = 100;

// Plus, in yen with tax. The same wherever it is sold.
export const PLUS_PRICE = { month: 480, year: 4800 } as const;

// The free trial of Plus, once per person.
export const TRIAL_DAYS = 14;

// Where a subscription was bought, and so where it is cancelled.
export type BillingStore = "web" | "app_store" | "play_store";

// The most views any layout may hold, whatever the plan.
export const MAX_VIEWS = 12;

// payment: the last renewal could not be charged. contracts: of several bought on
// the Web, more go on charging than the user would expect.
export type PlanNotice = "payment" | "contracts";

export interface PlanStatus {
  plan: Plan;
  // null: no end date, or on Free.
  expiresAt: string | null;
  trial: boolean;
  willRenew: boolean;
  // null on Free and for a Plus added by hand.
  store: BillingStore | null;
  // A contract bought on the Web may still charge, even on Free: a failed
  // renewal is retried after Plus has stopped. Offer the way to cancel.
  manageOnWeb: boolean;
  // About what was bought, even on Free; null when there is nothing to tell.
  notice: PlanNotice | null;
  // Plus can be bought on the Web now, and the user does not have it.
  canBuy: boolean;
  usage: {
    projects: number;
    recurring: number;
    storageBytes: number;
    storageLimitBytes: number;
    webViews: number;
    mobileViews: number;
  };
}

/** What the purchase page needs. */
export type PlusCheckout = {
  userId: string;
  email: string;
  // RevenueCat's public key for the Web.
  key: string;
  plan: Plan;
};

/*
 * `plan` below is Snapshot.plan: undefined means the plan limits are switched
 * off, and everything stays as it was before plans.
 */

export function viewLimit(plan: Plan | undefined): number {
  return plan ? PLAN_LIMITS[plan].views : MAX_VIEWS;
}

/** Widget slots numbered above this are locked. */
export function widgetLimit(plan: Plan | undefined): number {
  return PLAN_LIMITS[plan ?? "plus"].widgets;
}

/** A plan's retentionMonths in words. */
export function retentionPeriod(months: number): string {
  return months === 6
    ? "半年"
    : months % 12
      ? `${months}か月`
      : `${months / 12}年`;
}
const BOTH_PERIODS = `${retentionPeriod(PLAN_LIMITS.free.retentionMonths)}または${retentionPeriod(PLAN_LIMITS.plus.retentionMonths)}`;

export const COMPLETED_TASK_RETENTION_DESCRIPTION =
  "完了したタスクの保存期間は1年間です";

// Each project follows its host's plan, so the text covers both periods.
export function retentionDescription(plan: Plan | undefined): string {
  return plan
    ? `完了したタスクの保存期間は、プロジェクトにより${BOTH_PERIODS}です`
    : COMPLETED_TASK_RETENTION_DESCRIPTION;
}

export function retentionLabel(plan: Plan | undefined): string {
  return plan ? `${BOTH_PERIODS}保存` : "1年間保存";
}

export function retentionNotice(plan: Plan | undefined): string {
  return plan
    ? `タスク保存期間は、プロジェクトにより完了から${BOTH_PERIODS}です。期間を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。`
    : "タスク保存期間は完了から1年間です。1年を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。";
}

const planLimitErrorDataSchema = z.object({
  planLimit: z.enum([
    "projects",
    "members",
    "storage",
    "recurring",
    "widgets",
    "views",
    "calendar",
  ]),
  // self: Plus for oneself raises the limit. host: Plus for the project host
  // does. none: already on Plus.
  upgrade: z.enum(["self", "host", "none"]),
});
export type PlanLimitErrorData = z.infer<typeof planLimitErrorDataSchema>;
export type PlanLimitKind = PlanLimitErrorData["planLimit"];

export function planLimitErrorData(error: unknown): PlanLimitErrorData | null {
  const parsed = planLimitErrorDataSchema.safeParse(
    (error as { data?: unknown } | null | undefined)?.data,
  );
  return parsed.success ? parsed.data : null;
}

const JAPAN_OFFSET_MS = 9 * 60 * 60 * 1000;

// `months` calendar months before `now` in Japan time, as a UTC ISO string. A
// day the target month does not have becomes its last day.
export function retentionCutoff(now: Date, months: number): string {
  const date = new Date(now.getTime() + JAPAN_OFFSET_MS);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const lastDay = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return new Date(date.getTime() - JAPAN_OFFSET_MS).toISOString();
}
