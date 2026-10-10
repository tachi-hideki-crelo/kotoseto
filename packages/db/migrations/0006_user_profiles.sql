CREATE TABLE profile_avatars (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  mime TEXT NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
  size INTEGER NOT NULL CHECK(size>0 AND size<=2097152),
  object_key TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1,2)),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX profile_avatar_user_idx ON profile_avatars(user_id,created_at);
--> statement-breakpoint
CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT CHECK(name IS NULL OR length(name) BETWEEN 1 AND 60),
  avatar_id TEXT REFERENCES profile_avatars(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  updated_at TEXT NOT NULL
);
