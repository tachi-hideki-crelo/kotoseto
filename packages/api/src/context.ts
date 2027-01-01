import type { Database } from "@taskroom/db";
import type { Person } from "@taskroom/shared";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  BACKUPS: R2Bucket;
  SYNC: DurableObjectNamespace;
  ASSETS: Fetcher;
  APP_ENV: "development" | "production";
  APP_ORIGIN: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_SECRETS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  APPLE_SERVICE_ID?: string;
  OWNER_EMAIL?: string;
  RESEND_API_KEY?: string;
  AUTH_MAIL_FROM?: string;
  AUTH_EMAIL_ENABLED?: string;
  REPORT_MAIL_TO?: string;
  REVIEW_ACCOUNT_EMAIL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  D1_DATABASE_ID?: string;
  BACKUP_API_TOKEN?: string;
  BACKUP_RECOVERY_AT?: string;
  EXPO_PUSH_ACCESS_TOKEN?: string;
  ANDROID_RELEASE?: string;
  GOOGLE_CALENDAR_ENABLED?: string;
  STORAGE_TOTAL_LIMIT_BYTES?: string;
  PLAN_LIMITS_ENABLED?: string;
  WIDGET_REFRESH_MINUTES?: string;
  REVENUECAT_PROJECT_ID?: string;
  REVENUECAT_WEB_KEY?: string;
  REVENUECAT_ENVIRONMENT?: string;
  REVENUECAT_SECRET_KEY?: string;
  REVENUECAT_WEBHOOK_SECRET?: string;
}
export interface Context {
  env: Env;
  db: Database;
  user: Person;
  request: Request;
  local: boolean;
  sessionId: string;
  waitUntil: (promise: Promise<unknown>) => void;
}
