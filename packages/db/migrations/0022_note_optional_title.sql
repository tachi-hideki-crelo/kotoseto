CREATE TABLE `__new_personal_notes` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `title` text NOT NULL CHECK(length(`title`) BETWEEN 0 AND 200),
  `body` text NOT NULL DEFAULT '' CHECK(length(`body`)<=10000),
  `version` integer NOT NULL DEFAULT 1 CHECK(`version`>0),
  `task_id` text REFERENCES `tasks`(`id`) ON DELETE SET NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_personal_notes`(`id`, `user_id`, `title`, `body`, `version`, `task_id`, `created_at`, `updated_at`) SELECT `id`, `user_id`, `title`, `body`, `version`, `task_id`, `created_at`, `updated_at` FROM `personal_notes`;
--> statement-breakpoint
DROP TABLE `personal_notes`;
--> statement-breakpoint
ALTER TABLE `__new_personal_notes` RENAME TO `personal_notes`;
--> statement-breakpoint
CREATE INDEX `note_user_updated_idx` ON `personal_notes` (`user_id`,`updated_at`,`id`);
