CREATE TABLE `login_confirmation_challenges` (
	`session_id` text PRIMARY KEY,
	`nonce` text NOT NULL,
	`code_hash` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`delivered` integer DEFAULT false NOT NULL,
	`sent_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_login_confirmation_challenges_session_id_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON DELETE CASCADE,
	CONSTRAINT "login_confirmation_attempts_check" CHECK("attempts" BETWEEN 0 AND 5),
	CONSTRAINT "login_confirmation_delivered_check" CHECK("delivered" IN (0, 1))
);
--> statement-breakpoint
ALTER TABLE `session` ADD `email_confirmed` integer DEFAULT true NOT NULL;