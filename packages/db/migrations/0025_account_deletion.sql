-- A deleted account keeps its row (anonymized) so posts and tasks stay
-- attributed to a placeholder; deleted_at marks it as unable to sign in.
ALTER TABLE `user` ADD `deleted_at` integer;
