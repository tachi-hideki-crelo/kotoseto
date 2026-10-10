ALTER TABLE projects ADD COLUMN emoji TEXT CHECK(emoji IS NULL OR length(emoji) <= 16);
