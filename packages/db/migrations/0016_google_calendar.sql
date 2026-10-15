CREATE TABLE google_calendar_connections (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  calendar_id TEXT,
  calendar_tag TEXT NOT NULL UNIQUE,
  creation_pending INTEGER NOT NULL DEFAULT 0 CHECK(creation_pending IN (0,1)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  task_scope TEXT NOT NULL DEFAULT 'assigned' CHECK(task_scope IN ('assigned','projects')),
  project_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(project_ids) AND json_type(project_ids)='array'),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  task_cursor TEXT,
  cleanup_cursor TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK(failure_count>=0),
  next_sync_at INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX google_calendar_due_idx ON google_calendar_connections(enabled,next_sync_at,lease_until);
--> statement-breakpoint
CREATE TABLE google_calendar_events (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  fingerprint TEXT,
  removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1)),
  PRIMARY KEY(user_id,task_id)
);
