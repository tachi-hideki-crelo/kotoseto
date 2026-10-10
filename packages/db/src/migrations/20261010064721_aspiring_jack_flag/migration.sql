CREATE TABLE `push_deliveries` (
	`notification_id` text NOT NULL,
	`device_id` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`receipt_id` text,
	`updated_at` text NOT NULL,
	CONSTRAINT `push_deliveries_pk` PRIMARY KEY(`notification_id`, `device_id`),
	CONSTRAINT `fk_push_deliveries_notification_id_notifications_id_fk` FOREIGN KEY (`notification_id`) REFERENCES `notifications`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_push_deliveries_device_id_push_devices_id_fk` FOREIGN KEY (`device_id`) REFERENCES `push_devices`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `push_devices` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`token` text NOT NULL UNIQUE,
	`platform` text NOT NULL,
	`registered_at` text NOT NULL,
	CONSTRAINT `fk_push_devices_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `widget_slots` (
	`user_id` text NOT NULL,
	`slot` integer NOT NULL,
	`kind` text NOT NULL,
	`project_id` text,
	`assignee` text NOT NULL,
	`period` text NOT NULL,
	`priority` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `widget_slots_pk` PRIMARY KEY(`user_id`, `slot`),
	CONSTRAINT `fk_widget_slots_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_widget_slots_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`)
);
--> statement-breakpoint
CREATE INDEX `push_delivery_retry_idx` ON `push_deliveries` (`state`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `push_delivery_receipt_idx` ON `push_deliveries` (`state`,`updated_at`);--> statement-breakpoint
CREATE INDEX `push_device_user_idx` ON `push_devices` (`user_id`);--> statement-breakpoint
CREATE INDEX `push_device_session_idx` ON `push_devices` (`session_id`);--> statement-breakpoint
CREATE INDEX `task_history_idx` ON `tasks` (`project_id`,`status`,COALESCE(completed_at,updated_at),`id`);--> statement-breakpoint
CREATE INDEX `task_retention_idx` ON `tasks` (`status`,strftime('%Y-%m-%dT%H:%M:%fZ',COALESCE(completed_at,updated_at),'+9 hours','+1 year',CASE WHEN strftime('%m-%d',COALESCE(completed_at,updated_at),'+9 hours')='02-29' THEN '-1 day' ELSE '+0 day' END,'-9 hours'),`id`);