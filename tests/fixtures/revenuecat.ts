/*
 * What RevenueCat's API v2 answered in its sandbox on 2026-12-29 for contracts
 * bought on the Web. Only the IDs are made up. There a month lasts 5 minutes and
 * the grace of 14 days 3, so the times are close together.
 */
const entitlements = (items: object[]) => ({
  items,
  next_page: null,
  object: "list",
  url: "https://api.revenuecat.com/v2/projects/proj-test/subscriptions/sub-test/entitlements",
});
const plus = entitlements([
  {
    created_at: 1798479493841,
    display_name: "プラス",
    id: "entl-test",
    lookup_key: "plus",
    object: "entitlement",
    project_id: "proj-test",
    state: "active",
  },
]);
const trialing = {
  auto_renewal_status: "will_renew",
  country: "JP",
  current_period_ends_at: 1798480669387,
  current_period_starts_at: 1798480369387,
  customer_id: "demo-owner",
  // Not only for a contract that ends: also while it renews.
  ends_at: 1798480669387,
  entitlements: plus,
  environment: "sandbox",
  gives_access: true,
  id: "sub-test",
  management_url:
    "https://api.revenuecat.com/rcbilling/v1/customerportal/test/sub-test/portal",
  object: "subscription",
  original_customer_id: "demo-owner",
  ownership: "purchased",
  pending_changes: null as object | null,
  pending_payment: false,
  presented_offering_id: "ofrng-test",
  product_id: "prod-monthly",
  starts_at: 1798480369387,
  status: "trialing",
  store: "rc_billing",
  store_subscription_identifier: "tx-test",
  total_revenue_in_usd: {
    commission: 0,
    currency: "USD",
    gross: 0,
    proceeds: 0,
    tax: 0,
  },
};
// The end is the one of the grace; that of the paid period is its start.
const grace = {
  ...trialing,
  current_period_ends_at: 1798480849387,
  current_period_starts_at: 1798480669387,
  ends_at: 1798480849387,
  pending_payment: true,
  status: "in_grace_period",
};

export const RECORDED = {
  trialing,
  active: {
    ...trialing,
    status: "active",
    total_revenue_in_usd: {
      commission: 1.17,
      currency: "USD",
      gross: 29.65,
      proceeds: 28.48,
      tax: 0,
    },
  },
  cancelled: { ...trialing, auto_renewal_status: "will_not_renew" },
  // From yearly to monthly, at the end of the period.
  changing: {
    ...trialing,
    auto_renewal_status: "will_change_product",
    product_id: "prod-yearly",
    pending_changes: {
      product: {
        app_id: "app-test",
        created_at: 1798479349953,
        display_name: null,
        id: "prod-monthly",
        object: "product",
        one_time: null,
        state: "active",
        store_identifier: "plus_monthly",
        subscription: {
          duration: "P1M",
          grace_period_duration: "P2W",
          trial_duration: "P2W",
        },
        type: "subscription",
      },
    },
  },
  grace,
  // Without access there is no entitlement either.
  retrying: {
    ...grace,
    entitlements: entitlements([]),
    gives_access: false,
    status: "in_billing_retry",
  },
  expired: {
    ...trialing,
    auto_renewal_status: "will_not_renew",
    entitlements: entitlements([]),
    gives_access: false,
    status: "expired",
  },
};
