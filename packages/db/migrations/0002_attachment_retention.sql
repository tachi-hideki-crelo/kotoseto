ALTER TABLE `tasks` ADD `completed_at` text;
--> statement-breakpoint
UPDATE `tasks` SET `completed_at`=`updated_at` WHERE `status`='done' AND `completed_at` IS NULL;
