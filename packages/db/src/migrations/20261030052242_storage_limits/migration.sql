CREATE TABLE `storage_limits` (
	`user_id` text PRIMARY KEY,
	`bytes` integer NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_storage_limits_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "storage_limit_bytes_positive" CHECK("bytes" > 0)
);
--> statement-breakpoint
-- Projects created before host_id was recorded: the sole admin is the host.
-- Projects with zero or several admins stay hostless (no unambiguous host).
UPDATE projects SET host_id=(SELECT CASE WHEN COUNT(*)=1 THEN MAX(user_id) END FROM project_members WHERE project_id=projects.id AND role='admin') WHERE host_id IS NULL;
--> statement-breakpoint
CREATE INDEX `project_host_idx` ON `projects` (`host_id`);
--> statement-breakpoint
-- Hosts already holding 1 GiB or more get 1.5x their usage, at least 5 GiB,
-- so existing data is never over the new per-host limit.
INSERT INTO storage_limits(user_id,bytes,updated_at) SELECT p.host_id, MAX(CAST(SUM(a.size)*3/2 AS INTEGER), 5368709120), strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM attachments a JOIN projects p ON p.id=a.project_id WHERE p.host_id IS NOT NULL GROUP BY p.host_id HAVING SUM(a.size)>=1073741824;
--> statement-breakpoint
-- Bytes of an object queued for R2 deletion; they keep counting toward the app
-- total until the deletion job removes the object.
ALTER TABLE `file_deletions` ADD `size` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Deletions queued before this migration have no recorded size. Count each as
-- the largest possible attachment (MAX_FILE_SIZE) so they stay inside the app
-- total until the deletion job removes them; overcounting is the safe side.
UPDATE file_deletions SET size=20971520 WHERE size=0;
--> statement-breakpoint
-- Lets the app total skip queued keys whose attachment row still exists.
CREATE INDEX `attachment_object_key_idx` ON `attachments` (`object_key`);
