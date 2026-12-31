CREATE TABLE `widget_keys` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`key_hash` text NOT NULL UNIQUE,
	`platform` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_widget_keys_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `widget_key_user_idx` ON `widget_keys` (`user_id`);--> statement-breakpoint
CREATE INDEX `widget_key_session_idx` ON `widget_keys` (`session_id`);