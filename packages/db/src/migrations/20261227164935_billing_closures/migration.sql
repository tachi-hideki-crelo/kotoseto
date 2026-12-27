CREATE TABLE `billing_closures` (
	`user_id` text PRIMARY KEY,
	`created_at` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`known` integer DEFAULT 0 NOT NULL
);
