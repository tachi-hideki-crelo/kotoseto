CREATE TABLE `chat_read_states` (
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`last_read_sequence` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `chat_read_states_pk` PRIMARY KEY(`user_id`, `project_id`),
	CONSTRAINT `fk_chat_read_states_project_id_user_id_project_members_project_id_user_id_fk` FOREIGN KEY (`project_id`,`user_id`) REFERENCES `project_members`(`project_id`,`user_id`) ON DELETE CASCADE,
	CONSTRAINT "chat_read_sequence_nonnegative" CHECK("last_read_sequence" >= 0)
);
--> statement-breakpoint
CREATE TABLE `message_positions` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT,
	`message_id` text NOT NULL UNIQUE,
	CONSTRAINT `fk_message_positions_message_id_messages_id_fk` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TRIGGER `message_position_after_insert` AFTER INSERT ON `messages`
BEGIN
  INSERT INTO `message_positions` (`message_id`) VALUES (NEW.id);
END;
--> statement-breakpoint
INSERT OR IGNORE INTO `message_positions` (`message_id`)
SELECT `id` FROM `messages` ORDER BY `created_at`, `id`;
