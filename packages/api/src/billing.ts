import { ORPCError } from "@orpc/server";
import type { Plan, PlanNotice, PlusCheckout } from "@taskroom/shared";
import type { Context, Env } from "./context";
import {
  MAY_BE_RETRIED_SQL,
  planLimitsEnabled,
  planSql,
  RENEWAL_SLACK_DAYS,
  readPlan,
  webCheckoutKey,
} from "./plan";
import {
  billingReady,
  cancelSubscription,
  deleteCustomer,
  listSubscriptions,
  managementUrl,
  RevenueCatError,
  type RevenueCatSubscription,
} from "./revenuecat";
import { publish } from "./services";

// "stripe" is a contract we do not sell and could not open: none of these.
const STORES = new Map([
  ["rc_billing", "stripe"],
  ["app_store", "app_store"],
  ["play_store", "play_store"],
]);
const RENEWING = ["will_renew", "will_change_product", "has_already_renewed"];
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RECHECK_LIMIT = 10;
const RECHECK_LIMIT_OTHERS = 2;
// Apple goes on trying to collect a failed payment for this long.
const RECHECK_ENDED_DAYS = 60;
// RevenueCat allows 480 requests a minute to all of us together. What people do
// gets half, so that two windows of a minute that meet still fit, and the
// webhook, the rechecks and the closing of deleted accounts are not refused.
const USES_PER_MINUTE = 10;
const REQUESTS_PER_MINUTE_ALL = 240;
const CLOSING_LIMIT = 10;
export const CLOSING_RETRY_MS = 5 * MINUTE_MS;
const CLOSING_STUCK_ATTEMPTS = 10;

const end = (s: RevenueCatSubscription) => s.endsAt ?? Number.POSITIVE_INFINITY;
const lastToEnd = (subscriptions: RevenueCatSubscription[]) =>
  subscriptions.reduce<RevenueCatSubscription | null>(
    (best, s) => (best && end(best) >= end(s) ? best : s),
    null,
  );
const firstToEnd = (subscriptions: RevenueCatSubscription[]) =>
  subscriptions.reduce<RevenueCatSubscription | null>(
    (best, s) => (best && end(best) <= end(s) ? best : s),
    null,
  );

/**
 * Of the subscriptions giving Plus now, the one that lasts longest. Of two that
 * end together the one that renews, or the person would read that it all ends.
 */
const longestPlus = (subscriptions: RevenueCatSubscription[]) => {
  const plus = subscriptions.filter((s) => s.givesAccess && s.plus);
  return lastToEnd([...plus.filter(renews), ...plus.filter((s) => !renews(s))]);
};

// Saved as "stripe".
const soldOnWeb = (s: RevenueCatSubscription) => s.store === "rc_billing";

// A renewal that failed on the Web is retried for longer than our grace, with
// the access suspended: not Plus, yet it can still charge and start again. No
// check of the entitlement: it is gone with the access, and all we sell is Plus.
const retryingPayment = (s: RevenueCatSubscription) =>
  soldOnWeb(s) && s.status === "in_billing_retry";

// Only what we sold can be cancelled by us, and what is cancelled already is
// left alone, so a retry goes on where the last try stopped. But a failed
// renewal can show as will_not_renew while the card is still being tried.
const canStillCharge = (s: RevenueCatSubscription) =>
  soldOnWeb(s) &&
  s.status !== "expired" &&
  (s.autoRenewal !== "will_not_renew" ||
    s.status === "in_billing_retry" ||
    s.status === "in_grace_period");

/** The contracts on the Web that give Plus, or would once they are paid. */
const webContracts = (subscriptions: RevenueCatSubscription[]) =>
  subscriptions.filter(
    (s) => (soldOnWeb(s) && s.givesAccess && s.plus) || retryingPayment(s),
  );

// For the person themselves. canStillCharge also takes what was cancelled during
// the grace: that would go on hiding the contract they still have to cancel.
const renews = (s: RevenueCatSubscription) => RENEWING.includes(s.autoRenewal);

/**
 * What the person should be told about their contracts. current: the one that
 * gives them Plus, null when they are on Free.
 */
function noticeOf(
  subscriptions: RevenueCatSubscription[],
  current: RevenueCatSubscription | null,
): PlanNotice | null {
  // RevenueCat refuses the same product twice, but not a month beside a year.
  // One that goes on beside a cancelled one that lasts at least as long is told
  // as well: by the end of the longer one, everything would look cancelled.
  const contracts = webContracts(subscriptions);
  const charging = contracts.filter(renews);
  const hidden = contracts.some(
    (s) => !renews(s) && charging.some((other) => end(other) <= end(s)),
  );
  if (charging.length > 1 || hidden) return "contracts";
  // The end is then that of the grace, so it does not show a late payment.
  return current?.status === "in_grace_period" && renews(current)
    ? "payment"
    : null;
}

const reasonOf = (error: unknown) =>
  error instanceof RevenueCatError ? error.reason : "unexpected";

/**
 * Reads the user's subscriptions from RevenueCat again and writes the result.
 * Returns whether the user has Plus after that, from any source, and if not,
 * whether a payment on the Web is being retried. Throws a RevenueCatError,
 * leaving the row as it was, when they cannot be read.
 * expectCustomer: the caller knows RevenueCat has this user, so not being
 * found is such an error too.
 */
export async function syncBilling(
  env: Env,
  userId: string,
  waitUntil: (promise: Promise<unknown>) => void,
  { expectCustomer = false }: { expectCustomer?: boolean } = {},
): Promise<{ plus: boolean; unpaid: boolean }> {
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
    // Still a check of an ended purchase: without a new time the daily recheck
    // would come back to it on every run. The notice goes with the way to
    // cancel: while a payment may be retried, a wrong project id must not hide it.
    await env.DB.prepare(
      `UPDATE subscriptions SET notice=CASE WHEN ${MAY_BE_RETRIED_SQL} THEN notice END,updated_at=?1 WHERE user_id=?2 AND source='revenuecat' AND active=0 AND updated_at<?1`,
    )
      .bind(asked, userId)
      .run();
    return { plus: (await readPlan(env, userId)) === "plus", unpaid: false };
  }
  const current = longestPlus(subscriptions);
  // Beside a contract of an app store, the one on the Web is the one to keep
  // in the row: only we can show the way to cancel it.
  const onWeb = webContracts(subscriptions).length > 0;
  // A contract being retried is written even without Plus: the way to cancel and
  // the daily recheck go by the store and the end in the row.
  const retried = lastToEnd(subscriptions.filter(retryingPayment));
  const notice = noticeOf(subscriptions, current);
  const statements = current
    ? [
        env.DB.prepare(
          `INSERT INTO subscriptions(user_id,source,active,expires_at,trial,store,will_renew,notice,updated_at)
          SELECT id,'revenuecat',1,?,?,?,?,?,? FROM user WHERE id=? AND deleted_at IS NULL
          ON CONFLICT(user_id,source) DO UPDATE SET active=1,expires_at=excluded.expires_at,trial=excluded.trial,store=excluded.store,will_renew=excluded.will_renew,notice=excluded.notice,updated_at=excluded.updated_at
          WHERE excluded.updated_at>=subscriptions.updated_at`,
        ).bind(
          current.endsAt === null
            ? null
            : new Date(current.endsAt).toISOString(),
          current.status === "trialing" ? 1 : 0,
          STORES.get(onWeb ? "rc_billing" : current.store) ?? null,
          renews(current) ? 1 : 0,
          notice,
          asked,
          userId,
        ),
      ]
    : [
        env.DB.prepare(
          `INSERT INTO subscriptions(user_id,source,active,store,expires_at,notice,updated_at)
          SELECT id,'revenuecat',0,?,?,?,? FROM user WHERE id=? AND deleted_at IS NULL
          ON CONFLICT(user_id,source) DO UPDATE SET active=0,notice=excluded.notice,store=COALESCE(excluded.store,subscriptions.store),expires_at=COALESCE(excluded.expires_at,subscriptions.expires_at),updated_at=excluded.updated_at
          WHERE excluded.updated_at>subscriptions.updated_at`,
        ).bind(
          retried ? "stripe" : null,
          retried?.endsAt ? new Date(retried.endsAt).toISOString() : null,
          notice,
          asked,
          userId,
        ),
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
  const plus = (await readPlan(env, userId)) === "plus";
  return { plus, unpaid: !plus && subscriptions.some(retryingPayment) };
}

/** What the purchase page needs, or null while Plus is not sold on the Web. */
export async function plusCheckout(ctx: Context): Promise<PlusCheckout | null> {
  const key = webCheckoutKey(ctx.env);
  if (!key) return null;
  return {
    userId: ctx.user.id,
    email: ctx.user.email,
    key,
    plan: await readPlan(ctx.env, ctx.user.id),
  };
}

// A failure of RevenueCat is for the user to retry; only its reason is logged.
async function askRevenueCat<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof RevenueCatError)) throw error;
    console.error(
      JSON.stringify({
        event: "billing_request_failed",
        reason: error.reason,
      }),
    );
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message:
        "購入の状態を確認できませんでした。時間をおいて再試行してください。",
    });
  }
}

async function countRequests(ctx: Context, key: string, requests: number) {
  const window = Math.floor(Date.now() / MINUTE_MS);
  const counted = await ctx.env.DB.prepare(
    "INSERT INTO request_limits(key,count,expires_at) VALUES(?1,?2,?3) ON CONFLICT(key) DO UPDATE SET count=count+?2 RETURNING count",
  )
    .bind(`${key}:${window}`, requests, Date.now() + 2 * MINUTE_MS)
    .first<{ count: number }>();
  return counted?.count ?? 0;
}

// One count for everything a user can do that asks RevenueCat, and one of the
// requests of all users. The user's own goes first: someone over it must not
// use up what the others share.
async function countRevenueCatUse(ctx: Context, requests: number) {
  if (
    (await countRequests(ctx, `billing:${ctx.user.id}`, 1)) > USES_PER_MINUTE ||
    (await countRequests(ctx, "billing-all", requests)) >
      REQUESTS_PER_MINUTE_ALL
  )
    throw new ORPCError("TOO_MANY_REQUESTS", {
      message:
        "購入の状態の確認が続いています。1分ほど待って再試行してください。",
    });
}

/** Reads the purchase again now, so that a new one shows without the webhook. */
export async function refreshPlan(
  ctx: Context,
): Promise<{ plan: Plan; unpaid: boolean }> {
  if (!billingReady(ctx.env))
    return { plan: await readPlan(ctx.env, ctx.user.id), unpaid: false };
  await countRevenueCatUse(ctx, 1);
  const { plus, unpaid } = await askRevenueCat(() =>
    syncBilling(ctx.env, ctx.user.id, ctx.waitUntil),
  );
  return { plan: plus ? "plus" : "free", unpaid };
}

/** Where to change or cancel the subscription bought on the Web. */
export async function manageSubscription(
  ctx: Context,
): Promise<{ url: string }> {
  const notFound = () =>
    new ORPCError("NOT_FOUND", {
      message:
        "Web で購入した契約が見つかりません。すでに終了している可能性があります。",
    });
  if (!billingReady(ctx.env)) throw notFound();
  await countRevenueCatUse(ctx, 2);
  const url = await askRevenueCat(async () => {
    const subscriptions = await listSubscriptions(ctx.env, ctx.user.id);
    // The page shows one contract only. One that no longer charges must not
    // hide one that does, also not one being retried. Of several, the first to
    // end: once that is cancelled, the next one opens.
    const contracts = webContracts(subscriptions ?? []);
    const web =
      firstToEnd(contracts.filter(renews)) ??
      firstToEnd(contracts.filter(canStillCharge)) ??
      lastToEnd(contracts);
    return web && managementUrl(ctx.env, web.id);
  });
  if (!url) throw notFound();
  return { url };
}

/**
 * Asks again about the purchases, for the news that never arrived. Every hour
 * for those past their end that are Plus only by the slack, and once a day for
 * the others: a refund ends one early, and an ended one can start again.
 * Returns how many people were checked, and throws once all of them have been
 * tried when any could not be.
 */
export async function resyncBilling(
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
  now = new Date(),
): Promise<number> {
  if (!billingReady(env)) return 0;
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  // The overdue go first, but never take every place, and within each kind the
  // choice is random: a failure leaves updated_at as it was, so the same ten
  // people could fill every run. A row without an end that is not active is of
  // a person who never bought.
  const { results } = await env.DB.prepare(
    `SELECT id FROM (
      SELECT id,overdue,ROW_NUMBER() OVER (PARTITION BY overdue ORDER BY random()) AS place FROM (
        SELECT s.user_id AS id,s.updated_at AS updatedAt,COALESCE(s.active=1 AND s.expires_at<=?1 AND s.expires_at>?2,0) AS overdue
        FROM subscriptions s JOIN user u ON u.id=s.user_id
        WHERE u.deleted_at IS NULL AND s.source='revenuecat' AND (s.expires_at>?3 OR (s.expires_at IS NULL AND s.active=1))
      ) WHERE updatedAt<=CASE WHEN overdue THEN ?4 ELSE ?5 END
    ) ORDER BY CASE WHEN overdue THEN 1 WHEN place<=?6 THEN 0 ELSE 2 END,place LIMIT ?7`,
  )
    .bind(
      now.toISOString(),
      before(RENEWAL_SLACK_DAYS * DAY_MS),
      before(RECHECK_ENDED_DAYS * DAY_MS),
      before(HOUR_MS),
      before(DAY_MS),
      RECHECK_LIMIT_OTHERS,
      RECHECK_LIMIT,
    )
    .all<{ id: string }>();
  const synced = await Promise.allSettled(
    results.map(({ id }) => syncBilling(env, id, waitUntil)),
  );
  const reasons = synced
    .filter((result) => result.status === "rejected")
    .map(({ reason }) => reasonOf(reason));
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

/**
 * Puts a deleted account on the list closeBilling works through, or back at its
 * start: a purchase that went through after the deletion needs a new closing.
 * The failures stay counted, or repeated events would hide them. With `renew`
 * false an account already on the list is left as it is. `known`: a purchase
 * is on record. Only with billingReady or such a record: the table may not
 * exist before.
 */
export function closureStatement(
  env: Env,
  userId: string,
  now: Date,
  {
    delayMs = 0,
    known = false,
    renew = true,
  }: { delayMs?: number; known?: boolean; renew?: boolean } = {},
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO billing_closures(user_id,created_at,attempts,next_attempt_at,known) VALUES(?,?,0,?,?) ON CONFLICT(user_id) DO ${
      renew
        ? "UPDATE SET created_at=excluded.created_at,next_attempt_at=excluded.next_attempt_at,known=max(known,excluded.known)"
        : "NOTHING"
    }`,
  ).bind(
    userId,
    now.toISOString(),
    new Date(now.getTime() + delayMs).toISOString(),
    known ? 1 : 0,
  );
}

// An ID can be put on the list by hand, so somebody who has not left is passed
// over. No user row at all counts as left: the nightly cleanup may remove it.
const HAS_LEFT =
  "NOT EXISTS(SELECT 1 FROM user u WHERE u.id=billing_closures.user_id AND u.deleted_at IS NULL)";

// Returns whether RevenueCat has the customer.
async function stopWebBilling(env: Env, userId: string, known: boolean) {
  const subscriptions = await listSubscriptions(env, userId, "all");
  if (!subscriptions) {
    // A wrong project id also answers 404, and would leave a buyer charged.
    if (known) throw new RevenueCatError("unexpected");
    return false;
  }
  const cancelled = await Promise.allSettled(
    subscriptions
      .filter(canStillCharge)
      .map(({ id }) => cancelSubscription(env, id)),
  );
  const failed = cancelled.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return true;
}

/**
 * Stops what a deleted account still pays for on the Web, if it is on the list.
 * A failure of RevenueCat is not thrown: the list says when to try again.
 */
export async function closeBilling(
  env: Env,
  userId: string,
  now = new Date(),
): Promise<void> {
  if (!billingReady(env)) return;
  const row = await env.DB.prepare(
    `SELECT created_at AS createdAt,attempts,known FROM billing_closures WHERE user_id=? AND ${HAS_LEFT}`,
  )
    .bind(userId)
    .first<{ createdAt: string; attempts: number; known: number }>();
  if (!row) return;
  // A webhook may put the person back on the list meanwhile. That row has
  // another created_at, and has to stay as it is.
  const schedule = (attempts: number, next: number, known: number) =>
    env.DB.prepare(
      "UPDATE billing_closures SET attempts=?,next_attempt_at=?,known=? WHERE user_id=? AND created_at=?",
    ).bind(
      attempts,
      new Date(next).toISOString(),
      known,
      userId,
      row.createdAt,
    );
  // A purchase under way during the deletion can go through after the first
  // closing, and its webhook can get lost, so everyone is looked at again a day
  // later. Only that ends it, and not before a buyer has been found once: after
  // that a 404 is taken for a customer we have deleted.
  const lastLook = Date.parse(row.createdAt) + DAY_MS;
  const last = !row.known && now.getTime() >= lastLook;
  try {
    const found = await stopWebBilling(env, userId, !!row.known);
    // Lets the person's next account restore a purchase from an app store. Not
    // before the last look, nor when a webhook came meanwhile: without the
    // customer, a purchase that goes through late could not be found any more,
    // and would charge for good.
    if (last && found) {
      const same = await env.DB.prepare(
        "SELECT 1 FROM billing_closures WHERE user_id=? AND created_at=?",
      )
        .bind(userId, row.createdAt)
        .first();
      if (!same) return;
      await deleteCustomer(env, userId);
    }
  } catch (error) {
    const attempts = row.attempts + 1;
    console.warn(
      JSON.stringify({
        event: "billing_closure_failed",
        reason: reasonOf(error),
      }),
    );
    if (attempts >= CLOSING_STUCK_ATTEMPTS)
      console.error(
        JSON.stringify({ event: "billing_closure_stuck", attempts }),
      );
    const wait = Math.min(CLOSING_RETRY_MS * 2 ** row.attempts, DAY_MS);
    await schedule(attempts, now.getTime() + wait, row.known).run();
    return;
  }
  await (last
    ? env.DB.prepare(
        "DELETE FROM billing_closures WHERE user_id=? AND created_at=?",
      ).bind(userId, row.createdAt)
    : schedule(0, lastLook, 0)
  ).run();
}

/**
 * Closes the billing of the deleted accounts whose time has come, the longest
 * waiting first. Returns how many were tried, and throws once all of them have
 * been when the list itself could not be read or written for any.
 */
export async function closeDueBilling(
  env: Env,
  now = new Date(),
): Promise<number> {
  if (!billingReady(env)) return 0;
  const { results } = await env.DB.prepare(
    `SELECT user_id AS id FROM billing_closures WHERE next_attempt_at<=? AND ${HAS_LEFT} ORDER BY next_attempt_at LIMIT ?`,
  )
    .bind(now.toISOString(), CLOSING_LIMIT)
    .all<{ id: string }>();
  const closed = await Promise.allSettled(
    results.map(({ id }) => closeBilling(env, id, now)),
  );
  if (closed.some((result) => result.status === "rejected"))
    throw new Error("BillingClosureFailed");
  return results.length;
}
