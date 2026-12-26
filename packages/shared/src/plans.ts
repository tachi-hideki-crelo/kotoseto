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
