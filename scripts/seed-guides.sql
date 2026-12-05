-- Local development only. Never used by production migrations.
-- Runs after scripts/seed.sql on fresh local/E2E databases, where the 0028
-- backfill already ran on an empty user table. Every demo account counts as
-- having seen the welcome guide except demo-first (no projects) and
-- demo-invitee (one project), which the welcome guide E2E opens it for.
INSERT OR IGNORE INTO user_guides(user_id,platform,guide,seen_at)
SELECT u.id,p.value,'welcome','2026-12-05T00:00:00.000Z'
FROM user u, json_each('["web","mobile"]') p
WHERE u.id LIKE 'demo-%' AND u.id NOT IN ('demo-first','demo-invitee');
