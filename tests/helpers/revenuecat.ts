const HOST = "https://api.revenuecat.com";

/** A subscription as RevenueCat's API v2 sends it: a monthly one on the Web. */
export function rcSubscription(over: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    object: "subscription",
    id: `sub-${crypto.randomUUID()}`,
    customer_id: "customer",
    product_id: "prod-monthly",
    starts_at: now,
    current_period_starts_at: now,
    current_period_ends_at: now + 30 * 86_400_000,
    ends_at: null,
    gives_access: true,
    pending_payment: false,
    auto_renewal_status: "will_renew",
    status: "active",
    presented_offering_id: null,
    entitlements: rcEntitlements("plus"),
    environment: "production",
    store: "rc_billing",
    ...over,
  };
}
export const rcEntitlements = (...keys: string[]) => ({
  object: "list",
  items: keys.map((key) => ({
    object: "entitlement",
    lookup_key: key,
    id: `entl-${key}`,
    display_name: key,
  })),
  next_page: null,
  url: "/entitlements",
});

type Failure = number | "timeout" | { body: unknown };

/**
 * Stands in for RevenueCat. It answers this process's fetch until restore(),
 * and a Worker in Miniflare through startPlanWorker({ outbound: fake.handle }).
 */
export function fakeRevenueCat() {
  const original = globalThis.fetch;
  const customers = new Map<string, ReturnType<typeof rcSubscription>[]>();
  const calls: Request[] = [];
  const strays: string[] = [];
  let failure: Failure | null = null;
  let failing = /./;
  let held: Promise<void> | null = null;

  // The code under test may swallow the error, so restore() repeats it.
  const stray = (request: Request) => {
    const what = `${request.method} ${request.url}`;
    strays.push(what);
    return new Error(`Unexpected request in a RevenueCat test: ${what}`);
  };
  const answer = (request: Request): Response => {
    const url = new URL(request.url);
    if (failing.test(`${request.method} ${url.pathname}`)) {
      if (typeof failure === "number")
        return Response.json({ message: "failed" }, { status: failure });
      if (failure && typeof failure === "object")
        return Response.json(failure.body);
    }
    const [, cancelled] =
      url.pathname.match(
        /^\/v2\/projects\/[^/]+\/subscriptions\/([^/]+)\/actions\/cancel$/,
      ) ?? [];
    if (cancelled && request.method === "POST") {
      const item = [...customers.values()]
        .flat()
        .find(({ id }) => id === decodeURIComponent(cancelled));
      // Its answer to a second cancel is not documented: here it refuses.
      if (item?.auto_renewal_status === "will_not_renew")
        return Response.json({ type: "conflict" }, { status: 409 });
      if (!item)
        return Response.json({ type: "resource_missing" }, { status: 404 });
      item.auto_renewal_status = "will_not_renew";
      return Response.json(item);
    }
    const [, removed] =
      url.pathname.match(/^\/v2\/projects\/[^/]+\/customers\/([^/]+)$/) ?? [];
    if (removed && request.method === "DELETE")
      return customers.delete(decodeURIComponent(removed))
        ? Response.json({ object: "customer", deleted_at: Date.now() })
        : Response.json({ type: "resource_missing" }, { status: 404 });
    const [, subscription] =
      url.pathname.match(
        /^\/v2\/projects\/[^/]+\/subscriptions\/([^/]+)\/authenticated_management_url$/,
      ) ?? [];
    if (subscription && request.method === "GET") {
      const name = decodeURIComponent(subscription);
      return [...customers.values()].flat().some((item) => item.id === name)
        ? Response.json({
            object: "authenticated_management_url",
            management_url: `https://billing.revenuecat.com/${name}?token=test-only`,
          })
        : Response.json({ type: "resource_missing" }, { status: 404 });
    }
    const [, id] =
      url.pathname.match(
        /^\/v2\/projects\/[^/]+\/customers\/([^/]+)\/subscriptions$/,
      ) ?? [];
    if (!id || request.method !== "GET") throw stray(request);
    const found = customers.get(decodeURIComponent(id));
    if (!found)
      return Response.json({ type: "resource_missing" }, { status: 404 });
    const environment = url.searchParams.get("environment");
    return Response.json({
      object: "list",
      items: found.filter(
        (item) => !environment || item.environment === environment,
      ),
      next_page: null,
      url: url.pathname,
    });
  };
  const handle = async (request: Request): Promise<Response> => {
    if (new URL(request.url).origin !== HOST) throw stray(request);
    calls.push(request);
    // Left unanswered, so the Worker's own timeout ends the request.
    if (failure === "timeout") return new Promise(() => {});
    // Decided on arrival: a held answer is the state as it was then.
    const response = answer(request);
    const wait = held;
    held = null;
    await wait;
    return response;
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (failure !== "timeout") return handle(request);
    void handle(request);
    if (!init?.signal) throw new Error("The request has no timeout");
    // What AbortSignal.timeout() rejects with, without the wait.
    throw new DOMException("The operation timed out.", "TimeoutError");
  }) as typeof fetch;

  return {
    calls,
    handle,
    /** `null`: RevenueCat does not know the user. */
    set(
      userId: string,
      subscriptions: ReturnType<typeof rcSubscription>[] | null,
    ) {
      if (subscriptions) customers.set(userId, subscriptions);
      else customers.delete(userId);
    },
    /**
     * Every request fails this way until fail(null). `only` picks some of them,
     * by "METHOD /path"; a timeout is always for all.
     */
    fail(how: Failure | null, only = /./) {
      failure = how;
      failing = only;
    },
    /** Holds back the next answer until the returned function is called. */
    hold(): () => void {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    restore() {
      globalThis.fetch = original;
      if (strays.length)
        throw new Error(
          `Unexpected requests in a RevenueCat test: ${strays.join(", ")}`,
        );
    },
  };
}
