-- Deleted accounts whose billing on the Web may still have to be stopped. No
-- foreign key to user: the ID is all that is kept, and only until that is done.
CREATE TABLE `billing_closures` (
	`user_id` text PRIMARY KEY,
	`created_at` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL
);
