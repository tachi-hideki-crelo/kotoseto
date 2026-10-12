CREATE TABLE recurring_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  template_json TEXT NOT NULL CHECK(json_valid(template_json)),
  unit TEXT NOT NULL CHECK(unit IN ('day','week','month','year')),
  interval INTEGER NOT NULL CHECK(interval BETWEEN 1 AND 999 AND (unit!='year' OR interval=1)),
  advance_days INTEGER NOT NULL CHECK(advance_days BETWEEN 0 AND 365),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  next_occurrence INTEGER NOT NULL CHECK(next_occurrence>0),
  next_add_date TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX recurring_project_idx ON recurring_tasks(project_id,created_at);
--> statement-breakpoint
CREATE INDEX recurring_due_idx ON recurring_tasks(active,next_add_date);
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN recurring_task_id TEXT REFERENCES recurring_tasks(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN recurring_occurrence INTEGER;
--> statement-breakpoint
CREATE UNIQUE INDEX task_recurring_occurrence_unique ON tasks(recurring_task_id,recurring_occurrence);
