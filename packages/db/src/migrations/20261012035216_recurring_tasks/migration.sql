CREATE TABLE `recurring_tasks` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`creator_id` text NOT NULL,
	`template_json` text NOT NULL,
	`unit` text NOT NULL,
	`interval` integer NOT NULL,
	`advance_days` integer NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`next_occurrence` integer NOT NULL,
	`next_add_date` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_recurring_tasks_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_recurring_tasks_creator_id_user_id_fk` FOREIGN KEY (`creator_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "recurring_template_json" CHECK(json_valid("template_json")),
	CONSTRAINT "recurring_unit" CHECK("unit" IN ('day','week','month','year')),
	CONSTRAINT "recurring_interval" CHECK("interval" BETWEEN 1 AND 999 AND ("unit"!='year' OR "interval"=1)),
	CONSTRAINT "recurring_advance" CHECK("advance_days" BETWEEN 0 AND 365),
	CONSTRAINT "recurring_active" CHECK("active" IN (0,1)),
	CONSTRAINT "recurring_cursor" CHECK("next_occurrence">0),
	CONSTRAINT "recurring_version" CHECK("version">0)
);
--> statement-breakpoint
ALTER TABLE `tasks` ADD `recurring_task_id` text REFERENCES recurring_tasks(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `recurring_occurrence` integer;--> statement-breakpoint
CREATE INDEX `recurring_project_idx` ON `recurring_tasks` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `recurring_due_idx` ON `recurring_tasks` (`active`,`next_add_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_recurring_occurrence_unique` ON `tasks` (`recurring_task_id`,`recurring_occurrence`);