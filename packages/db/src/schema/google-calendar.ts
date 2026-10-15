import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { account, user } from "./auth";
export const googleCalendarConnections = sqliteTable(
  "google_calendar_connections",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").references(() => account.id, {
      onDelete: "set null",
    }),
    calendarId: text("calendar_id"),
    calendarTag: text("calendar_tag").notNull().unique(),
    creationPending: integer("creation_pending").notNull().default(0),
    enabled: integer().notNull().default(0),
    taskScope: text("task_scope", { enum: ["assigned", "projects"] })
      .notNull()
      .default("assigned"),
    projectIds: text("project_ids").notNull().default("[]"),
    version: integer().notNull().default(1),
    taskCursor: text("task_cursor"),
    cleanupCursor: text("cleanup_cursor"),
    lastSyncAt: text("last_sync_at"),
    lastError: text("last_error"),
    failureCount: integer("failure_count").notNull().default(0),
    nextSyncAt: integer("next_sync_at").notNull().default(0),
    leaseToken: text("lease_token"),
    leaseUntil: integer("lease_until").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("google_calendar_due_idx").on(t.enabled, t.nextSyncAt, t.leaseUntil),
    check("google_calendar_enabled_check", sql`${t.enabled} IN (0,1)`),
    check("google_calendar_creation_check", sql`${t.creationPending} IN (0,1)`),
    check(
      "google_calendar_scope_check",
      sql`${t.taskScope} IN ('assigned','projects')`,
    ),
    check(
      "google_calendar_projects_check",
      sql`json_valid(${t.projectIds}) AND json_type(${t.projectIds})='array'`,
    ),
    check("google_calendar_version_check", sql`${t.version}>0`),
    check("google_calendar_failure_count_check", sql`${t.failureCount}>=0`),
  ],
);
// Keep mappings after task deletion, so the next sync can remove its Google event.
export const googleCalendarEvents = sqliteTable(
  "google_calendar_events",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    calendarId: text("calendar_id").notNull(),
    eventId: text("event_id").notNull(),
    fingerprint: text(),
    removed: integer().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.taskId] }),
    check("google_calendar_event_removed_check", sql`${t.removed} IN (0,1)`),
  ],
);
