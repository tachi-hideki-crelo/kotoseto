CREATE TABLE `file_deletions` (
	`object_key` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `host_id` text REFERENCES user(id);--> statement-breakpoint
CREATE INDEX `file_deletion_created_idx` ON `file_deletions` (`created_at`,`object_key`);
--> statement-breakpoint
UPDATE projects SET host_id=(SELECT CASE WHEN COUNT(*)=1 THEN MAX(user_id) END FROM project_members WHERE project_id=projects.id AND role='admin');
