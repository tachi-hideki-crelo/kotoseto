import { ORPCError } from "@orpc/server";
import {
  type BillingStore,
  DEFAULT_LAYOUT,
  PLAN_LIMITS,
  type Plan,
  type PlanLimitErrorData,
  type PlanLimitKind,
  type PlanNotice,
  type PlanStatus,
} from "@taskroom/shared";
import type { Context, Env } from "./context";
import { billingReady } from "./revenuecat";

// Stands in for "unlimited" so callers can always compare against a number.
const UNLIMITED = 1000000000;
// The limits in force while the switch is off.
export const LIMITS_OFF = {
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

/** The public key to sell Plus on the Web with, or null while it is not sold. */
export function webCheckoutKey(env: Env): string | null {
  return planLimitsEnabled(env) && billingReady(env)
    ? env.REVENUECAT_WEB_KEY || null
    : null;
}

/*
 * The SQL helpers below embed `userExpr` (an SQL expression for a user id, such
 * as "?" or "p.host_id") exactly once, on or off, so a "?" always takes one
 * bind. A column in it must not be named like one of subscriptions' own
 * (user_id) unless it is qualified, or it would refer to the inner table.
 */

// A renewal notice that is late must not drop a paying user to Free: the
// store's 14 days of payment grace, plus 2. The end of a contract arrives as
// active=0, so it does not get to use this.
export const RENEWAL_SLACK_DAYS = 16;

/** SQL that is true for a row of subscriptions (as "sub") giving Plus. */
export function givesPlusSql(now?: Date): string {
  const daysAgo = (days: number) =>
    now
      ? `'${new Date(now.getTime() - days * 86400000).toISOString()}'`
      : `strftime('%Y-%m-%dT%H:%M:%fZ','now','-${days} days')`;
  return `sub.active=1 AND (sub.expires_at IS NULL OR sub.expires_at>CASE sub.source WHEN 'revenuecat' THEN ${daysAgo(RENEWAL_SLACK_DAYS)} ELSE ${daysAgo(0)} END)`;
}
// A failed renewal on the Web is retried for up to 30 days, the last ones
// without Plus. The rest is margin: a button too many only finds no contract.
const WEB_RETRY_DAYS = 60;
/** SQL that is true for a row of subscriptions whose payment may be retried. */
const MAY_BE_RETRIED_SQL = `store='stripe' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-${WEB_RETRY_DAYS} days')`;
// RevenueCat's Web purchases are saved as 'stripe'.
const BILLING_STORES = new Map<string | null, BillingStore>([
  ["stripe", "web"],
  ["app_store", "app_store"],
  ["play_store", "play_store"],
]);
// The rows that give the user Plus.
const currentPlusSql = (userExpr: string, now?: Date) =>
  `sub.user_id=${userExpr} AND ${givesPlusSql(now)}`;

/** SQL returning 'plus' or 'free'. */
export function planSql(userExpr: string, now?: Date): string {
  return `CASE WHEN EXISTS(SELECT 1 FROM subscriptions sub WHERE ${currentPlusSql(userExpr, now)}) THEN 'plus' ELSE 'free' END`;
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

/** Where the user's Plus was bought, even beside one added by hand; or null. */
export async function purchasedFrom(
  env: Env,
  userId: string,
): Promise<BillingStore | null> {
  const row = await env.DB.prepare(
    `SELECT store FROM subscriptions sub WHERE ${currentPlusSql("?")} AND sub.source='revenuecat'`,
  )
    .bind(userId)
    .first<{ store: string | null }>();
  return BILLING_STORES.get(row?.store ?? null) ?? null;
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
  // The limit was set for this user by hand, so Plus would not change it.
  fixed?: boolean;
}): ORPCError<"FORBIDDEN", PlanLimitErrorData> {
  return new ORPCError("FORBIDDEN", {
    message: input.message,
    data: {
      planLimit: input.kind,
      upgrade:
        input.plan === "plus" || input.fixed
          ? "none"
          : input.owner
            ? "self"
            : "host",
    },
  });
}

/**
 * The current user's plan and usage; null while the switch is off.
 * `readStorage` is storage.ts' storageUsage, passed in because that file
 * depends on this one.
 */
export async function planStatus(
  ctx: Context,
  readStorage: (
    ctx: Context,
  ) => Promise<{ usedBytes: number; limitBytes: number }>,
): Promise<PlanStatus | null> {
  if (!planLimitsEnabled(ctx.env)) return null;
  // The layout the snapshot shows: that of the user's first workspace.
  const views = (table: "page_layouts" | "mobile_page_layouts") =>
    `(SELECT json_array_length(data,'$.views') FROM ${table} WHERE user_id=?1 AND workspace_id=(SELECT MIN(workspace_id) FROM workspace_members WHERE user_id=?1))`;
  const [{ results: sources }, counts, storage] = await Promise.all([
    // With several sources, the one that lasts longest comes first.
    ctx.env.DB.prepare(
      `SELECT source,expires_at AS expiresAt,trial,will_renew AS willRenew,store FROM subscriptions sub WHERE ${currentPlusSql("?")} ORDER BY expires_at IS NULL DESC,expires_at DESC`,
    )
      .bind(ctx.user.id)
      .all<{
        source: string;
        expiresAt: string | null;
        trial: number;
        willRenew: number;
        store: string | null;
      }>(),
    // Nothing may read RevenueCat again once a contract is over, so what is told
    // about it ends here, together with the way to cancel.
    ctx.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM projects WHERE host_id=?1) AS projects,
        (SELECT COUNT(*) FROM recurring_tasks r JOIN projects p ON p.id=r.project_id WHERE p.host_id=?1) AS recurring,
        ${views("page_layouts")} AS webViews,
        ${views("mobile_page_layouts")} AS mobileViews,
        (SELECT notice FROM subscriptions WHERE user_id=?1 AND source='revenuecat' AND (active=1 OR ${MAY_BE_RETRIED_SQL})) AS notice,
        EXISTS(SELECT 1 FROM subscriptions WHERE user_id=?1 AND source='revenuecat' AND (active=1 AND store='stripe' OR ${MAY_BE_RETRIED_SQL})) AS manageOnWeb`,
    )
      .bind(ctx.user.id)
      .first<{
        projects: number;
        recurring: number;
        webViews: number | null;
        mobileViews: number | null;
        notice: PlanNotice | null;
        manageOnWeb: number;
      }>(),
    readStorage(ctx),
  ]);
  const plus = sources[0];
  // A purchase has to stay cancellable when a Plus added by hand outlasts it.
  const bought = sources.find(({ source }) => source === "revenuecat");
  return {
    plan: plus ? "plus" : "free",
    expiresAt: plus?.expiresAt ?? null,
    trial: plus?.trial === 1,
    willRenew: plus?.willRenew === 1,
    store: BILLING_STORES.get(bought?.store ?? null) ?? null,
    manageOnWeb: counts?.manageOnWeb === 1,
    notice: counts?.notice ?? null,
    canBuy: !plus && webCheckoutKey(ctx.env) !== null,
    usage: {
      projects: counts?.projects ?? 0,
      recurring: counts?.recurring ?? 0,
      storageBytes: storage.usedBytes,
      storageLimitBytes: storage.limitBytes,
      // Nothing saved yet: the default layout is on screen.
      webViews: counts?.webViews ?? DEFAULT_LAYOUT.views.length,
      mobileViews: counts?.mobileViews ?? DEFAULT_LAYOUT.views.length,
    },
  };
}
