-- No stored record proves an existing account passed a login code (0014 marked
-- old sessions confirmed, and sessions skip the code while AUTH_EMAIL_ENABLED
-- is off), so every account is marked on its next passed code instead.
ALTER TABLE `user` ADD `login_confirmed_at` integer;
