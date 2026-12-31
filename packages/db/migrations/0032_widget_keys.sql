-- What a home screen widget shows its requests with: one hashed key per
-- installation (packages/api/src/widget-key.ts). session_id is not a foreign
-- key, so a login that merely expires keeps its keys.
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
--> statement-breakpoint
-- What ends a login or changes a password ends the keys in the same statement,
-- so neither can succeed without the other. A login that merely expired keeps
-- its keys. session.expires_at is in milliseconds.
CREATE TRIGGER `widget_keys_after_session_delete` AFTER DELETE ON `session`
WHEN OLD.`expires_at` > CAST(unixepoch('subsec') * 1000 AS INTEGER)
BEGIN
	DELETE FROM `widget_keys` WHERE `session_id` = OLD.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `widget_keys_after_password_change` AFTER UPDATE OF `password` ON `account`
WHEN NEW.`password` IS NOT OLD.`password`
BEGIN
	DELETE FROM `widget_keys` WHERE `user_id` = NEW.`user_id`;
END;
--> statement-breakpoint
-- A first password, set through a reset by someone who used Google or Apple.
CREATE TRIGGER `widget_keys_after_password_insert` AFTER INSERT ON `account`
WHEN NEW.`password` IS NOT NULL
BEGIN
	DELETE FROM `widget_keys` WHERE `user_id` = NEW.`user_id`;
END;
