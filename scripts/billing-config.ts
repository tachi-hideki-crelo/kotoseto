/** Why the billing settings of the deployed Worker must not be published. */
export function billingConfigFailures(vars: {
  REVENUECAT_WEB_KEY?: string;
  REVENUECAT_ENVIRONMENT?: string;
}): string[] {
  // A sandbox purchase takes test cards, so it would give Plus for nothing.
  return vars.REVENUECAT_WEB_KEY?.startsWith("rcb_sb_") ||
    vars.REVENUECAT_ENVIRONMENT === "sandbox"
    ? [
        "RevenueCatのsandboxの設定（REVENUECAT_WEB_KEY、REVENUECAT_ENVIRONMENT）は公開できません。本番の値にしてください。",
      ]
    : [];
}
