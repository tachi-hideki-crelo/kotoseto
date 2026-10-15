CREATE TABLE `message_replies` (
	`message_id` text PRIMARY KEY,
	`root_message_id` text NOT NULL,
	`project_id` text NOT NULL,
	CONSTRAINT `fk_message_replies_message_id_project_id_messages_id_project_id_fk` FOREIGN KEY (`message_id`,`project_id`) REFERENCES `messages`(`id`,`project_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_message_replies_root_message_id_project_id_messages_id_project_id_fk` FOREIGN KEY (`root_message_id`,`project_id`) REFERENCES `messages`(`id`,`project_id`) ON DELETE CASCADE,
	CONSTRAINT "message_reply_not_self" CHECK("message_id" != "root_message_id")
);
--> statement-breakpoint
CREATE INDEX `message_reply_root_idx` ON `message_replies` (`root_message_id`,`message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_id_project_unique` ON `messages` (`id`,`project_id`);