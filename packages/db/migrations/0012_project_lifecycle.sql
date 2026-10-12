ALTER TABLE projects ADD COLUMN host_id TEXT REFERENCES user(id);
--> statement-breakpoint
UPDATE projects SET host_id=(SELECT CASE WHEN COUNT(*)=1 THEN MAX(user_id) END FROM project_members WHERE project_id=projects.id AND role='admin');
--> statement-breakpoint
CREATE TABLE file_deletions (
  object_key TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX file_deletion_created_idx ON file_deletions(created_at,object_key);
