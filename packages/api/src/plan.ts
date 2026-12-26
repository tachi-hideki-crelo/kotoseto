import { ORPCError } from "@orpc/server";
import {
  PLAN_LIMITS,
  type Plan,
  type PlanLimitErrorData,
  type PlanLimitKind,
} from "@taskroom/shared";
import type { Env } from "./context";

// Stands in for "unlimited" so callers can always compare against a number.
const UNLIMITED = 1000000000;
// The limits in force while the switch is off.
const LIMITS_OFF = {
  projects: UNLIMITED,
  members: UNLIMITED,
  storageBytes: 1073741824,
  recurring: UNLIMITED,
  widgets: 4,
  views: 12,
} as const;

export type CountedLimit = keyof typeof LIMITS_OFF;

export function planLimitsEnabled(
  env: Pick<Env, "PLAN_LIMITS_ENABLED">,
): boolean {
  return env.PLAN_LIMITS_ENABLED === "true";
}

/*
 * The SQL helpers below embed `userExpr` (an SQL expression for a user id, such
 * as "?" or "p.host_id") exactly once, on or off, so a "?" always takes one
 * bind. A column in it must not be named like one of subscriptions' own
 * (user_id) unless it is qualified, or it would refer to the inner table.
 */

/** SQL returning 'plus' or 'free'. */
export function planSql(userExpr: string, now?: Date): string {
  const time = now
    ? `'${now.toISOString()}'`
    : "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  return `CASE WHEN EXISTS(SELECT 1 FROM subscriptions sub WHERE sub.user_id=${userExpr} AND sub.active=1 AND (sub.expires_at IS NULL OR sub.expires_at>${time})) THEN 'plus' ELSE 'free' END`;
}

// While the switch is off the SQL must not read subscriptions, but it still has
// to take the same binds.
const constantSql = (userExpr: string, value: number) =>
  `CASE WHEN ${userExpr} IS NULL THEN ${value} ELSE ${value} END`;

const byPlanSql = (userExpr: string, plus: number, free: number) =>
  `CASE WHEN (${planSql(userExpr)})='plus' THEN ${plus} ELSE ${free} END`;

/** SQL returning the number `limit` allows the user. */
export function planLimitSql(
  env: Env,
  limit: CountedLimit,
  userExpr: string,
): string {
  if (!planLimitsEnabled(env)) return constantSql(userExpr, LIMITS_OFF[limit]);
  return byPlanSql(
    userExpr,
    PLAN_LIMITS.plus[limit] ?? UNLIMITED,
    PLAN_LIMITS.free[limit] ?? UNLIMITED,
  );
}

/** SQL returning 1 when the user may use a Plus-only feature. */
export function plusOnlySql(env: Env, userExpr: string): string {
  if (!planLimitsEnabled(env)) return constantSql(userExpr, 1);
  return byPlanSql(userExpr, 1, 0);
}

/** The user's actual plan, whether or not the limits are switched on. */
export async function readPlan(env: Env, userId: string | null): Promise<Plan> {
  if (!userId) return "free";
  const row = await env.DB.prepare(`SELECT ${planSql("?")} AS plan`)
    .bind(userId)
    .first<{ plan: Plan }>();
  return row?.plan ?? "free";
}

/**
 * `plan` is the plan the limit came from, and `owner` whether that plan is the
 * current user's own.
 */
export function planLimitError(input: {
  kind: PlanLimitKind;
  message: string;
  plan: Plan;
  owner: boolean;
}): ORPCError<"FORBIDDEN", PlanLimitErrorData> {
  return new ORPCError("FORBIDDEN", {
    message: input.message,
    data: {
      planLimit: input.kind,
      upgrade: input.plan === "plus" ? "none" : input.owner ? "self" : "host",
    },
  });
}
