-- Deleted accounts whose billing on the Web may still have to be stopped. No
-- foreign key to user: little more than the ID is kept, and only until that is
-- done. known: a purchase was on record, so RevenueCat must have the customer.
CREATE TABLE `billing_closures` (
	`user_id` text PRIMARY KEY,
	`created_at` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`known` integer DEFAULT 0 NOT NULL
);
