-- Local development only. Never used by production migrations.
-- Runs after scripts/seed.sql on fresh local/E2E databases, where the 0024
-- host backfill already ran on an empty projects table.
UPDATE projects SET host_id='demo-owner' WHERE id IN ('project-web','project-brand','project-team') AND host_id IS NULL;
UPDATE projects SET host_id='demo-outsider' WHERE id='project-private' AND host_id IS NULL;
UPDATE projects SET host_id='demo-invitee' WHERE id='project-invitee' AND host_id IS NULL;
