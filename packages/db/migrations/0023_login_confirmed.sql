-- No stored record proves an existing account passed a login code (0014 marked
-- old sessions confirmed, and sessions skip the code while AUTH_EMAIL_ENABLED
-- is off), so every account is marked on its next passed code instead.
ALTER TABLE `user` ADD `login_confirmed_at` integer;
--> statement-breakpoint
-- Accounts that exist when this runs came through invitations, not open
-- registration, so their codes do not draw from the capped sign-up pool.
ALTER TABLE `user` ADD `invited_era` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `user` SET `invited_era` = 1;
