-- Blocking and reporting. user_blocks rows go with either user (CASCADE).
-- Reports outlive the people in them. Account deletion only anonymizes the
-- user row, so the ids stay; they are cleared (SET NULL) only if a user row is
-- actually deleted, and the snapshot of the post stays as the operator's record. message_id and
-- project_id carry no foreign key so a report outlives the post and project.
CREATE TABLE `reports` (
	`id` text PRIMARY KEY,
	`reporter_id` text,
	`target_user_id` text,
	`message_id` text,
	`project_id` text,
	`reason` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`snapshot` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`resolution` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`closed_at` text,
	CONSTRAINT `fk_reports_reporter_id_user_id_fk` FOREIGN KEY (`reporter_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_reports_target_user_id_user_id_fk` FOREIGN KEY (`target_user_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT "report_reason" CHECK("reason" IN ('spam','harassment','inappropriate','other')),
	CONSTRAINT "report_status" CHECK("status" IN ('open','resolved','dismissed'))
);
--> statement-breakpoint
CREATE TABLE `user_blocks` (
	`blocker_id` text NOT NULL,
	`blocked_id` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `user_blocks_pk` PRIMARY KEY(`blocker_id`, `blocked_id`),
	CONSTRAINT `fk_user_blocks_blocker_id_user_id_fk` FOREIGN KEY (`blocker_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_user_blocks_blocked_id_user_id_fk` FOREIGN KEY (`blocked_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "user_block_not_self" CHECK("blocker_id"<>"blocked_id")
);
--> statement-breakpoint
-- Who a notification came from; plain text, no foreign key. New notifications
-- carry it; existing mentions get their post's author below so a block removes
-- them too. Older notifications of other kinds stay NULL.
ALTER TABLE `notifications` ADD `actor_id` text;
--> statement-breakpoint
UPDATE `notifications` SET `actor_id`=(SELECT `author_id` FROM `messages` WHERE `messages`.`id`=`notifications`.`message_id`) WHERE `kind`='mention' AND `actor_id` IS NULL;
--> statement-breakpoint
-- Set (ms since epoch, like deleted_at) when an operator suspends the account.
ALTER TABLE `user` ADD `suspended_at` integer;
--> statement-breakpoint
CREATE INDEX `report_status_idx` ON `reports` (`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `report_reporter_idx` ON `reports` (`reporter_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `user_block_blocked_idx` ON `user_blocks` (`blocked_id`);

--> statement-breakpoint
-- relatedPerson looks up the messages a person wrote in the viewer's projects.
CREATE INDEX `message_author_idx` ON `messages` (`author_id`,`project_id`);
