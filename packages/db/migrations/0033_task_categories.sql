-- Categories of a project's tasks, shared by everyone in the project. Nobody's
-- user ID is kept. name_key is the name as compared (categoryNameKey).
CREATE TABLE `task_categories` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`emoji` text NOT NULL,
	`color` text NOT NULL,
	`position` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_task_categories_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT "task_category_name" CHECK(length("name") BETWEEN 1 AND 20),
	CONSTRAINT "task_category_emoji" CHECK(length("emoji") BETWEEN 1 AND 16),
	CONSTRAINT "task_category_position" CHECK("position">=0),
	CONSTRAINT "task_category_version" CHECK("version">0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_category_name_unique` ON `task_categories` (`project_id`,`name_key`);
--> statement-breakpoint
-- A JSON array of up to three task_categories IDs of the task's project. The
-- API keeps only existing ones, and takes a deleted category out of the tasks.
ALTER TABLE `tasks` ADD COLUMN `category_ids` text DEFAULT '[]' NOT NULL CHECK(json_valid(`category_ids`) AND json_type(`category_ids`)='array' AND json_array_length(`category_ids`)<=3);
--> statement-breakpoint
-- The categories a task or calendar widget is limited to. Empty means all.
ALTER TABLE `widget_slots` ADD COLUMN `category_ids` text DEFAULT '[]' NOT NULL CHECK(json_valid(`category_ids`) AND json_type(`category_ids`)='array');
