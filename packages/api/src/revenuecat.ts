import { z } from "zod";
import type { Env } from "./context";

export type BillingEnv = Pick<
  Env,
  "REVENUECAT_PROJECT_ID" | "REVENUECAT_SECRET_KEY" | "REVENUECAT_ENVIRONMENT"
>;
export type RevenueCatSubscription = {
  id: string;
  // "rc_billing", "stripe", "app_store", "play_store", "promotional" or others.
  store: string;
  givesAccess: boolean;
  plus: boolean;
  status: string;
  autoRenewal: string;
  // In milliseconds; null when it has no end.
  endsAt: number | null;
};
type FailureReason =
  | "timeout"
  | "network"
  | "unauthorized"
  | "rate_limited"
  | "unexpected";
/** Carries the reason only: the rest could hold a user id or a response. */
export class RevenueCatError extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}

// Past the year 9999, toISOString() adds a sign and no longer sorts as text.
const timestamp = z.number().min(0).max(253402300799999).nullable();
// There is no paging: a second page fails the check instead of being missed.
// The last page has next_page null or, as the docs also say, no such field.
const noNextPage = z.null().optional();
const responseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      store: z.string(),
      gives_access: z.boolean(),
      status: z.string(),
      auto_renewal_status: z.string(),
      current_period_ends_at: timestamp,
      ends_at: timestamp,
      entitlements: z.object({
        items: z.array(z.object({ lookup_key: z.string() })),
        next_page: noNextPage,
      }),
    }),
  ),
  next_page: noNextPage,
});

export function billingReady(env: BillingEnv): boolean {
  return !!env.REVENUECAT_PROJECT_ID && !!env.REVENUECAT_SECRET_KEY;
}

export function revenueCatEnvironment(env: BillingEnv) {
  return env.REVENUECAT_ENVIRONMENT === "sandbox" ? "sandbox" : "production";
}

async function request(
  env: BillingEnv,
  path: string,
  method: "GET" | "POST" | "DELETE" = "GET",
) {
  // Without the project id the answer would be 404, as for an unknown user.
  if (!env.REVENUECAT_PROJECT_ID || !env.REVENUECAT_SECRET_KEY)
    throw new RevenueCatError("unauthorized");
  try {
    const response = await fetch(
      `https://api.revenuecat.com/v2/projects/${encodeURIComponent(env.REVENUECAT_PROJECT_ID)}${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${env.REVENUECAT_SECRET_KEY}` },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      },
    );
    return { status: response.status, body: await response.text() };
  } catch (error) {
    throw new RevenueCatError(
      error instanceof Error && error.name === "TimeoutError"
        ? "timeout"
        : "network",
    );
  }
}

// Any host: RevenueCat does not document which it uses, and refusing a new one
// would take away the only way to cancel.
const managementSchema = z.object({
  management_url: z.url({ protocol: /^https$/ }),
});

function parse<T>(schema: z.ZodType<T>, body: string): T {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new RevenueCatError("unexpected");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new RevenueCatError("unexpected");
  return parsed.data;
}

const toSubscriptions = (body: string): RevenueCatSubscription[] =>
  parse(responseSchema, body).items.map((item) => ({
    id: item.id,
    store: item.store,
    givesAccess: item.gives_access,
    plus: item.entitlements.items.some(
      ({ lookup_key }) => lookup_key === "plus",
    ),
    status: item.status,
    autoRenewal: item.auto_renewal_status,
    endsAt: item.ends_at ?? item.current_period_ends_at,
  }));

const failure = (status: number) =>
  new RevenueCatError(
    status === 401 || status === 403
      ? "unauthorized"
      : status === 429
        ? "rate_limited"
        : "unexpected",
  );

/**
 * The user's subscriptions, or null when RevenueCat does not know the user.
 * "all" asks for sandbox and production, whatever the setting.
 */
export async function listSubscriptions(
  env: BillingEnv,
  userId: string,
  environment: "current" | "all" = "current",
): Promise<RevenueCatSubscription[] | null> {
  const lists = await Promise.all(
    (environment === "all"
      ? ["production", "sandbox"]
      : [revenueCatEnvironment(env)]
    ).map(async (name) => {
      const { status, body } = await request(
        env,
        `/customers/${encodeURIComponent(userId)}/subscriptions?limit=100&environment=${name}`,
      );
      if (status === 200) return toSubscriptions(body);
      if (status === 404) return null;
      throw failure(status);
    }),
  );
  const known = lists.filter((list) => list !== null);
  return known.length ? known.flat() : null;
}

/**
 * A link that signs the user in to manage a Web subscription. It works once and
 * for a few minutes, and lets its holder cancel: never save or log it.
 */
export async function managementUrl(
  env: BillingEnv,
  subscriptionId: string,
): Promise<string> {
  const { status, body } = await request(
    env,
    `/subscriptions/${encodeURIComponent(subscriptionId)}/authenticated_management_url`,
  );
  if (status !== 200) throw failure(status);
  return parse(managementSchema, body).management_url;
}

/**
 * Stops the renewal of a Web subscription; the paid period runs to its end.
 * What RevenueCat answers for one already cancelled is not documented, so that
 * is a failure here: the next listSubscriptions shows that it is cancelled.
 */
export async function cancelSubscription(
  env: BillingEnv,
  subscriptionId: string,
): Promise<void> {
  const { status } = await request(
    env,
    `/subscriptions/${encodeURIComponent(subscriptionId)}/actions/cancel`,
    "POST",
  );
  if (status < 200 || status > 299) throw failure(status);
}

/** Removes the customer; one RevenueCat does not know is already removed. */
export async function deleteCustomer(
  env: BillingEnv,
  userId: string,
): Promise<void> {
  const { status } = await request(
    env,
    `/customers/${encodeURIComponent(userId)}`,
    "DELETE",
  );
  if (status !== 404 && (status < 200 || status > 299)) throw failure(status);
}
