CREATE TABLE `profile_avatars` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`mime` text NOT NULL,
	`size` integer NOT NULL,
	`object_key` text NOT NULL UNIQUE,
	`hash` text NOT NULL,
	`ready` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_profile_avatars_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "profile_avatar_mime" CHECK("mime" IN ('image/jpeg','image/png','image/webp')),
	CONSTRAINT "profile_avatar_size" CHECK("size">0 AND "size"<=2097152),
	CONSTRAINT "profile_avatar_ready" CHECK("ready" IN (0,1,2))
);
--> statement-breakpoint
CREATE TABLE `user_profiles` (
	`user_id` text PRIMARY KEY,
	`name` text,
	`avatar_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_user_profiles_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_user_profiles_avatar_id_profile_avatars_id_fk` FOREIGN KEY (`avatar_id`) REFERENCES `profile_avatars`(`id`) ON DELETE SET NULL,
	CONSTRAINT "profile_name" CHECK("name" IS NULL OR length("name") BETWEEN 1 AND 60),
	CONSTRAINT "profile_version" CHECK("version">0)
);
--> statement-breakpoint
CREATE INDEX `profile_avatar_user_idx` ON `profile_avatars` (`user_id`,`created_at`);