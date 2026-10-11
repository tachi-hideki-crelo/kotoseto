CREATE TABLE `personal_notes` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`task_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_personal_notes_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_personal_notes_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE SET NULL,
	CONSTRAINT "note_title" CHECK(length("title") BETWEEN 1 AND 200),
	CONSTRAINT "note_body" CHECK(length("body")<=10000),
	CONSTRAINT "note_version" CHECK("version">0)
);
--> statement-breakpoint
CREATE INDEX `note_user_updated_idx` ON `personal_notes` (`user_id`,`updated_at`,`id`);