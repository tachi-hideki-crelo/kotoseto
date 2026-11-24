-- Unfinished new tasks saved to come back to, kept per person on the server so
-- every device sees them. Deleted with the account (PERSONAL_TABLES); a
-- deleted project's drafts keep their input and lose the project.
CREATE TABLE `task_drafts` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`project_id` text,
	`data` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_task_drafts_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_task_drafts_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE SET NULL,
	CONSTRAINT "task_draft_data" CHECK(json_valid("data") AND length("data")<=100000),
	CONSTRAINT "task_draft_version" CHECK("version">0)
);
--> statement-breakpoint
CREATE INDEX `task_draft_user_idx` ON `task_drafts` (`user_id`,`updated_at`,`id`);
