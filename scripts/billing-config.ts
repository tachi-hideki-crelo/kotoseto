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
  // With keep_vars a line left out does not unset the value published before:
  // the switch would stay on, or a key of the sandbox in use.
  if (vars.PLAN_LIMITS_ENABLED === "false") return failures;
  if (vars.PLAN_LIMITS_ENABLED !== "true")
    return [
      ...failures,
      'PLAN_LIMITS_ENABLEDを"true"か"false"でvarsに書いてください。行を消しても、前に公開した値が残ります。',
    ];
  // An empty key is how selling alone is stopped; a blank one, or the
  // manual's <placeholder>, is a mistake.
  const missing = [
    !/^[^\s<>]+$/.test(vars.REVENUECAT_PROJECT_ID ?? "") &&
      "REVENUECAT_PROJECT_ID",
    !/^[^\s<>]*$/.test(vars.REVENUECAT_WEB_KEY ?? " ") &&
      'REVENUECAT_WEB_KEY（販売だけを止めるときは""）',
    vars.REVENUECAT_ENVIRONMENT !== "production" &&
      'REVENUECAT_ENVIRONMENT（"production"）',
  ].filter((name) => name !== false);
  if (missing.length)
    failures.push(
      `PLAN_LIMITS_ENABLEDを"true"にするときは、次の値もvarsに正しく書いてください：${missing.join("、")}`,
    );
  return failures;
}
