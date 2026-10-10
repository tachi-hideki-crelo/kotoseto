CREATE INDEX `task_history_idx` ON `tasks` (`project_id`,`status`,COALESCE(completed_at,updated_at),`id`);
--> statement-breakpoint
CREATE INDEX `task_retention_idx` ON `tasks` (`status`,strftime('%Y-%m-%dT%H:%M:%fZ',COALESCE(completed_at,updated_at),'+9 hours','+1 year',CASE WHEN strftime('%m-%d',COALESCE(completed_at,updated_at),'+9 hours')='02-29' THEN '-1 day' ELSE '+0 day' END,'-9 hours'),`id`);
