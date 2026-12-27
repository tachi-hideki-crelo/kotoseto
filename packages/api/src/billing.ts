import type { Env } from "./context";
import {
  planLimitsEnabled,
  planSql,
  RENEWAL_SLACK_DAYS,
  readPlan,
} from "./plan";
import {
  billingReady,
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
const RECHECK_AFTER_MS = 60 * 60 * 1000;
const RECHECK_CURRENT_AFTER_MS = 24 * 60 * 60 * 1000;
const RECHECK_LIMIT = 10;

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
 * expectCustomer: the caller knows RevenueCat has this user, so not being
 * found is such an error too.
 */
export async function syncBilling(
  env: Env,
  userId: string,
  waitUntil: (promise: Promise<unknown>) => void,
  { expectCustomer = false }: { expectCustomer?: boolean } = {},
): Promise<boolean> {
  // Of two syncs at once, the one that asked later knows better, whichever is
  // answered first. So a row is as old as its question, and "nothing" is
  // written too, or an older answer would find no trace of it. When both asked
  // in the same millisecond Plus stays: the recheck ends it if that was wrong,
  // while nothing would give a lost one back.
  const asked = new Date().toISOString();
  const subscriptions = await listSubscriptions(env, userId);
  if (!subscriptions) {
    if (expectCustomer) throw new RevenueCatError("unexpected");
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
          `INSERT INTO subscriptions(user_id,source,active,updated_at)
          SELECT id,'revenuecat',0,? FROM user WHERE id=? AND deleted_at IS NULL
          ON CONFLICT(user_id,source) DO UPDATE SET active=0,updated_at=excluded.updated_at
          WHERE excluded.updated_at>subscriptions.updated_at`,
        ).bind(asked, userId),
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

/**
 * Asks again about the purchases, for the news that never arrived: soon after
 * their end, and once a day before it, as a refund ends one early. Returns how
 * many people were checked, and throws once all of them have been tried when
 * any could not be.
 */
export async function resyncBilling(
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
  now = new Date(),
): Promise<number> {
  if (!billingReady(env)) return 0;
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  // Past the slack a row gives no Plus, so it is left alone: a person who
  // keeps failing does not hold a place for ever.
  // Those past their end go first, as they are about to lose Plus. Then at
  // random: a failure leaves updated_at as it was, so by age the same ten could
  // fill every run.
  const { results } = await env.DB.prepare(
    `SELECT s.user_id AS id FROM subscriptions s JOIN user u ON u.id=s.user_id
    WHERE u.deleted_at IS NULL AND s.source='revenuecat' AND s.active=1
      AND CASE WHEN s.expires_at<=?1 THEN s.expires_at>?2 AND s.updated_at<=?3 ELSE s.updated_at<=?4 END
    ORDER BY COALESCE(s.expires_at<=?1,0) DESC,random() LIMIT ?5`,
  )
    .bind(
      now.toISOString(),
      before(RENEWAL_SLACK_DAYS * 86_400_000),
      before(RECHECK_AFTER_MS),
      before(RECHECK_CURRENT_AFTER_MS),
      RECHECK_LIMIT,
    )
    .all<{ id: string }>();
  const synced = await Promise.allSettled(
    results.map(({ id }) => syncBilling(env, id, waitUntil)),
  );
  const reasons = synced
    .filter((result) => result.status === "rejected")
    .map(({ reason }) =>
      reason instanceof RevenueCatError ? reason.reason : "unexpected",
    );
  if (reasons.length) {
    // The reasons only: the rest could hold a user id or a response.
    console.error(
      JSON.stringify({
        event: "billing_resync_failed",
        failed: reasons.length,
        reasons: [...new Set(reasons)],
      }),
    );
    throw new Error("BillingResyncFailed");
  }
  return results.length;
}
