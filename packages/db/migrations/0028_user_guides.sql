-- Which first-run guides a person has closed, per layout platform. Deleted
-- with the account (PERSONAL_TABLES).
CREATE TABLE `user_guides` (
	`user_id` text NOT NULL,
	`platform` text NOT NULL,
	`guide` text NOT NULL,
	`seen_at` text NOT NULL,
	CONSTRAINT `user_guides_pk` PRIMARY KEY(`user_id`, `platform`, `guide`),
	CONSTRAINT `fk_user_guides_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "user_guide_platform" CHECK("platform" IN ('web','mobile'))
);

--> statement-breakpoint
-- Everyone who already has an account when this runs is using the app
-- already, so the welcome guide only opens on its own for people who sign up
-- afterwards. They can still open it from the settings.
INSERT OR IGNORE INTO `user_guides`(`user_id`,`platform`,`guide`,`seen_at`)
SELECT `user`.`id`,`p`.`value`,'welcome',strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM `user`, json_each('["web","mobile"]') AS `p`;
