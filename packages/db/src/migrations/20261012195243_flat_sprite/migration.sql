CREATE TABLE `project_completion_preferences` (
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`enabled` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `project_completion_preferences_pk` PRIMARY KEY(`user_id`, `project_id`),
	CONSTRAINT `fk_project_completion_preferences_project_id_user_id_project_members_project_id_user_id_fk` FOREIGN KEY (`project_id`,`user_id`) REFERENCES `project_members`(`project_id`,`user_id`) ON DELETE CASCADE,
	CONSTRAINT "project_completion_enabled" CHECK("enabled" IN (0,1)),
	CONSTRAINT "project_completion_version" CHECK("version">0)
);
--> statement-breakpoint
CREATE TABLE `task_completion_preferences` (
	`user_id` text NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`enabled` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `task_completion_preferences_pk` PRIMARY KEY(`user_id`, `task_id`),
	CONSTRAINT `fk_task_completion_preferences_task_id_tasks_id_fk` FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_task_completion_preferences_project_id_user_id_project_members_project_id_user_id_fk` FOREIGN KEY (`project_id`,`user_id`) REFERENCES `project_members`(`project_id`,`user_id`) ON DELETE CASCADE,
	CONSTRAINT "task_completion_enabled" CHECK("enabled" IN (0,1)),
	CONSTRAINT "task_completion_version" CHECK("version">0)
);
--> statement-breakpoint
CREATE INDEX `task_completion_task_idx` ON `task_completion_preferences` (`task_id`);--> statement-breakpoint
CREATE INDEX `task_completion_member_idx` ON `task_completion_preferences` (`project_id`,`user_id`);