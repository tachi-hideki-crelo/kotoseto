CREATE TABLE `google_calendar_connections` (
	`user_id` text PRIMARY KEY,
	`account_id` text,
	`calendar_id` text,
	`calendar_tag` text NOT NULL UNIQUE,
	`creation_pending` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT 0 NOT NULL,
	`task_scope` text DEFAULT 'assigned' NOT NULL,
	`project_ids` text DEFAULT '[]' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`task_cursor` text,
	`cleanup_cursor` text,
	`last_sync_at` text,
	`last_error` text,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`next_sync_at` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_google_calendar_connections_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_google_calendar_connections_account_id_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE SET NULL,
	CONSTRAINT "google_calendar_enabled_check" CHECK("enabled" IN (0,1)),
	CONSTRAINT "google_calendar_creation_check" CHECK("creation_pending" IN (0,1)),
	CONSTRAINT "google_calendar_scope_check" CHECK("task_scope" IN ('assigned','projects')),
	CONSTRAINT "google_calendar_projects_check" CHECK(json_valid("project_ids") AND json_type("project_ids")='array'),
	CONSTRAINT "google_calendar_version_check" CHECK("version">0),
	CONSTRAINT "google_calendar_failure_count_check" CHECK("failure_count">=0)
);
--> statement-breakpoint
CREATE TABLE `google_calendar_events` (
	`user_id` text NOT NULL,
	`task_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`event_id` text NOT NULL,
	`fingerprint` text,
	`removed` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `google_calendar_events_pk` PRIMARY KEY(`user_id`, `task_id`),
	CONSTRAINT `fk_google_calendar_events_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "google_calendar_event_removed_check" CHECK("removed" IN (0,1))
);
--> statement-breakpoint
CREATE INDEX `google_calendar_due_idx` ON `google_calendar_connections` (`enabled`,`next_sync_at`,`lease_until`);