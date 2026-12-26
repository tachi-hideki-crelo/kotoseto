-- One row per user and source, so an update from RevenueCat never replaces a
-- plan the operator granted by hand. Deleted with the account (PERSONAL_TABLES).
CREATE TABLE `subscriptions` (
	`user_id` text NOT NULL,
	`source` text NOT NULL,
	`active` integer NOT NULL,
	`expires_at` text,
	`trial` integer DEFAULT false NOT NULL,
	`store` text,
	`will_renew` integer DEFAULT false NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `subscriptions_pk` PRIMARY KEY(`user_id`, `source`),
	CONSTRAINT `fk_subscriptions_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "subscription_source" CHECK("source" IN ('manual','revenuecat'))
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_tier` text DEFAULT 'free' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_grace_until` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_mail` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_mail_failed_at` text;
--> statement-breakpoint
ALTER TABLE `projects` ADD `retention_warned_at` text;
