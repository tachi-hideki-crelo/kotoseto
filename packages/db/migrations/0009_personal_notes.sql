CREATE TABLE `personal_notes` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `title` text NOT NULL CHECK(length(`title`) BETWEEN 1 AND 200),
  `body` text NOT NULL DEFAULT '' CHECK(length(`body`)<=10000),
  `version` integer NOT NULL DEFAULT 1 CHECK(`version`>0),
  `task_id` text REFERENCES `tasks`(`id`) ON DELETE SET NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `note_user_updated_idx` ON `personal_notes` (`user_id`,`updated_at`,`id`);
