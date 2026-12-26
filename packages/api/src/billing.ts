import type { Env } from "./context";
import { planLimitsEnabled, planSql, readPlan } from "./plan";
import {
  listSubscriptions,
  RevenueCatError,
  type RevenueCatSubscription,
} from "./revenuecat";
import { publish } from "./services";

const STORES = new Map([
  ["rc_billing", "stripe"],
  ["stripe", "stripe"],
  ["app_store", "app_store"],
  ["play_store", "play_store"],
]);
const RENEWING = ["will_renew", "will_change_product", "has_already_renewed"];

/** Of the subscriptions giving Plus now, the one that lasts longest. */
function longestPlus(subscriptions: RevenueCatSubscription[]) {
  const end = (s: RevenueCatSubscription) =>
    s.endsAt ?? Number.POSITIVE_INFINITY;
  return subscriptions
    .filter((s) => s.givesAccess && s.plus)
    .reduce<RevenueCatSubscription | null>(
      (best, s) => (best && end(best) >= end(s) ? best : s),
      null,
    );
}

/**
 * Reads the user's subscriptions from RevenueCat again and writes the result.
 * Returns whether the user has Plus after that, from any source. Throws a
 * RevenueCatError, leaving the row as it was, when they cannot be read.
 */
export async function syncBilling(
  env: Env,
  userId: string,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<boolean> {
  // Of two syncs at once, the one that asked later knows better, whichever is
  // answered first. So a row is as old as its question.
  const asked = new Date().toISOString();
  const subscriptions = await listSubscriptions(env, userId);
  if (!subscriptions) {
    // A wrong project id also answers 404, and must not end everyone's Plus.
    const active = await env.DB.prepare(
      "SELECT 1 FROM subscriptions WHERE user_id=? AND source='revenuecat' AND active=1",
    )
      .bind(userId)
      .first();
    if (active) throw new RevenueCatError("unexpected");
    return (await readPlan(env, userId)) === "plus";
  }
  const current = longestPlus(subscriptions);
  const statements = current
    ? [
        env.DB.prepare(
          `INSERT INTO subscriptions(user_id,source,active,expires_at,trial,store,will_renew,updated_at)
          SELECT id,'revenuecat',1,?,?,?,?,? FROM user WHERE id=? AND deleted_at IS NULL
          ON CONFLICT(user_id,source) DO UPDATE SET active=1,expires_at=excluded.expires_at,trial=excluded.trial,store=excluded.store,will_renew=excluded.will_renew,updated_at=excluded.updated_at
          WHERE excluded.updated_at>=subscriptions.updated_at`,
        ).bind(
          current.endsAt === null
            ? null
            : new Date(current.endsAt).toISOString(),
          current.status === "trialing" ? 1 : 0,
          STORES.get(current.store) ?? null,
          RENEWING.includes(current.autoRenewal) ? 1 : 0,
          asked,
          userId,
        ),
      ]
    : [
        env.DB.prepare(
          "UPDATE subscriptions SET active=0,updated_at=? WHERE user_id=? AND source='revenuecat' AND updated_at<=?",
        ).bind(asked, userId, asked),
      ];
  // Without this, a Plus that ends before the nightly cleanup has seen it would
  // leave the projects without their grace period. The plan is read in SQL, as
  // the row above may have lost to a newer one.
  if (current && planLimitsEnabled(env))
    statements.push(
      env.DB.prepare(
        `UPDATE projects SET retention_tier='plus',retention_grace_until=NULL,retention_mail=NULL,retention_mail_failed_at=NULL,retention_warned_at=NULL WHERE host_id=? AND (${planSql("projects.host_id")})='plus' AND (retention_tier<>'plus' OR retention_grace_until IS NOT NULL OR retention_mail IS NOT NULL OR retention_warned_at IS NOT NULL)`,
      ).bind(userId),
    );
  const [written] = await env.DB.batch(statements);
  if (written.meta.changes) publish(env, waitUntil, `user:${userId}`);
  return (await readPlan(env, userId)) === "plus";
}
