ALTER TABLE `user` ADD `login_confirmed_at` integer;
--> statement-breakpoint
-- Only accounts with evidence of a passed login code count as confirmed: an
-- email/password account, which only becomes verified by passing one, or a
-- confirmed session created after the code shipped. 0014 marked every older
-- session confirmed, so sessions before 2026-10-20 JST (1792422000000 ms) are
-- not evidence. Others are marked on their next passed code.
UPDATE `user` SET `login_confirmed_at` = `created_at` WHERE `login_confirmed_at` IS NULL AND (EXISTS (SELECT 1 FROM `session` WHERE `session`.`user_id` = `user`.`id` AND `session`.`email_confirmed` = 1 AND `session`.`created_at` >= 1792422000000) OR (`email_verified` = 1 AND EXISTS (SELECT 1 FROM `account` WHERE `account`.`user_id` = `user`.`id` AND `account`.`provider_id` = 'credential')));
