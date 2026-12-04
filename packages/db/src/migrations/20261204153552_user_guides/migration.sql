CREATE TABLE `user_guides` (
	`user_id` text NOT NULL,
	`platform` text NOT NULL,
	`guide` text NOT NULL,
	`seen_at` text NOT NULL,
	CONSTRAINT `user_guides_pk` PRIMARY KEY(`user_id`, `platform`, `guide`),
	CONSTRAINT `fk_user_guides_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "user_guide_platform" CHECK("platform" IN ('web','mobile'))
);
