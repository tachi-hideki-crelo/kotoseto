CREATE TABLE `push_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
	`session_id` text NOT NULL,
	`token` text NOT NULL UNIQUE,
	`platform` text NOT NULL,
	`registered_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `push_device_user_idx` ON `push_devices` (`user_id`);
--> statement-breakpoint
CREATE INDEX `push_device_session_idx` ON `push_devices` (`session_id`);
--> statement-breakpoint
CREATE TABLE `push_deliveries` (
	`notification_id` text NOT NULL REFERENCES `notifications`(`id`) ON DELETE CASCADE,
	`device_id` text NOT NULL REFERENCES `push_devices`(`id`) ON DELETE CASCADE,
	`state` text NOT NULL DEFAULT 'pending',
	`attempts` integer NOT NULL DEFAULT 0,
	`next_attempt_at` text NOT NULL,
	`receipt_id` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY (`notification_id`, `device_id`)
);
--> statement-breakpoint
CREATE INDEX `push_delivery_retry_idx` ON `push_deliveries` (`state`, `next_attempt_at`);
--> statement-breakpoint
CREATE INDEX `push_delivery_receipt_idx` ON `push_deliveries` (`state`, `updated_at`);
--> statement-breakpoint
CREATE TABLE `widget_slots` (
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
	`slot` integer NOT NULL CHECK (`slot` BETWEEN 1 AND 4),
	`kind` text NOT NULL,
	`project_id` text REFERENCES `projects`(`id`),
	`assignee` text NOT NULL,
	`period` text NOT NULL,
	`priority` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY (`user_id`, `slot`)
);
