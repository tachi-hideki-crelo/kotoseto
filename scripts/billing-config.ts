/** Why the billing settings of the deployed Worker must not be published. */
export function billingConfigFailures(vars: {
  PLAN_LIMITS_ENABLED?: string;
  REVENUECAT_PROJECT_ID?: string;
  REVENUECAT_WEB_KEY?: string;
  REVENUECAT_ENVIRONMENT?: string;
}): string[] {
  const failures: string[] = [];
  // A sandbox purchase takes test cards, so it would give Plus for nothing.
  if (
    vars.REVENUECAT_WEB_KEY?.startsWith("rcb_sb_") ||
    vars.REVENUECAT_ENVIRONMENT === "sandbox"
  )
    failures.push(
      "RevenueCatのsandboxの設定（REVENUECAT_WEB_KEY、REVENUECAT_ENVIRONMENT）は公開できません。本番の値にしてください。",
    );
  if (vars.PLAN_LIMITS_ENABLED !== "true") return failures;
  // With keep_vars a line left out does not unset the value published before,
  // which may be the sandbox's. An empty key is how selling alone is stopped.
  const missing = [
    !vars.REVENUECAT_PROJECT_ID && "REVENUECAT_PROJECT_ID",
    vars.REVENUECAT_WEB_KEY === undefined &&
      'REVENUECAT_WEB_KEY（販売だけを止めるときは""）',
    vars.REVENUECAT_ENVIRONMENT !== "production" &&
      'REVENUECAT_ENVIRONMENT（"production"）',
  ].filter((name) => name !== false);
  if (missing.length)
    failures.push(
      `PLAN_LIMITS_ENABLEDを"true"にするときは、次の値もvarsに書いてください：${missing.join("、")}`,
    );
  return failures;
}
