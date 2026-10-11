CREATE TABLE mobile_page_layouts (
  user_id TEXT NOT NULL REFERENCES user(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(user_id, workspace_id)
);
--> statement-breakpoint
-- Preserve the current individual display once, then keep the platforms separate.
INSERT OR IGNORE INTO mobile_page_layouts(user_id,workspace_id,data,version)
SELECT user_id,workspace_id,data,version FROM page_layouts;
