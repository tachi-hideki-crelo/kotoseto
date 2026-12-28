import { readFile } from "node:fs/promises";
import { z } from "zod";
import { billingConfigFailures } from "./billing-config";

const config = z
  .object({
    name: z.string(),
    account_id: z
      .string()
      .regex(/^[a-f0-9]{32}$/)
      .optional(),
    vars: z.object({
      APP_ENV: z.literal("production"),
      APP_ORIGIN: z.url(),
      OWNER_EMAIL: z.email(),
      REPORT_MAIL_TO: z.email(),
      CLOUDFLARE_ACCOUNT_ID: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .optional(),
      D1_DATABASE_ID: z.uuid().optional(),
      PLAN_LIMITS_ENABLED: z.string().optional(),
      REVENUECAT_PROJECT_ID: z.string().optional(),
      REVENUECAT_WEB_KEY: z.string().optional(),
      REVENUECAT_ENVIRONMENT: z.string().optional(),
    }),
    d1_databases: z
      .array(z.object({ binding: z.string(), database_id: z.uuid() }))
      .min(1),
    r2_buckets: z
      .array(z.object({ binding: z.string(), bucket_name: z.string().min(1) }))
      .min(2),
  })
  .parse(
    JSON.parse(
      await readFile(
        new URL("../apps/server/wrangler.jsonc", import.meta.url),
        "utf8",
      ),
    ),
  );
const origin = new URL(config.vars.APP_ORIGIN);
const failures: string[] = [];
if (!config.account_id)
  failures.push(
    "コトセト専用Cloudflareアカウントのaccount_idを設定してください。",
  );
if (
  !config.vars.CLOUDFLARE_ACCOUNT_ID ||
  config.vars.CLOUDFLARE_ACCOUNT_ID !== config.account_id
)
  failures.push("CLOUDFLARE_ACCOUNT_IDをaccount_idと一致させてください。");
if (
  !config.vars.D1_DATABASE_ID ||
  config.vars.D1_DATABASE_ID !== config.d1_databases[0]?.database_id
)
  failures.push(
    "バックアップ用D1_DATABASE_IDをD1のdatabase_idと一致させてください。",
  );
if (
  origin.protocol !== "https:" ||
  origin.hostname.endsWith(".invalid") ||
  origin.hostname === "localhost" ||
  origin.pathname !== "/" ||
  origin.search ||
  origin.hash
)
  failures.push("APP_ORIGINを公開先のHTTPSオリジンに設定してください。");
if (
  config.d1_databases.some(
    (d) => d.database_id === "00000000-0000-0000-0000-000000000000",
  )
)
  failures.push("本番D1を作成し、そのdatabase_idを設定してください。");
for (const name of ["FILES", "BACKUPS"])
  if (!config.r2_buckets.some((b) => b.binding === name))
    failures.push(`${name}用の非公開R2バケットを設定してください。`);
failures.push(...billingConfigFailures(config.vars));
if (failures.length) {
  console.error(
    `公開設定が未完了です。\n${failures.join("\n")}\ndocs/DEPLOYMENT.md を確認してください。`,
  );
  process.exitCode = 1;
} else
  console.info(
    "公開設定の形式を確認しました。Cloudflareのログイン、Secrets、DBマイグレーションは公開手順に従い別途確認してください。",
  );
