ALTER TABLE `user` ADD `login_confirmed_at` integer;
--> statement-breakpoint
-- Every account before open registration came through an invitation, so all
-- existing users count as having passed a login code.
UPDATE `user` SET `login_confirmed_at` = `created_at` WHERE `login_confirmed_at` IS NULL;
