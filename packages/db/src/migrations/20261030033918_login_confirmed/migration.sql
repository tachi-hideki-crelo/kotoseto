ALTER TABLE `user` ADD `login_confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `user` ADD `invited_era` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `user` SET `invited_era` = 1;
