CREATE TABLE `mobile_page_layouts` (
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`data` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	CONSTRAINT `mobile_page_layouts_pk` PRIMARY KEY(`user_id`, `workspace_id`),
	CONSTRAINT `fk_mobile_page_layouts_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_mobile_page_layouts_workspace_id_workspaces_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`)
);
--> statement-breakpoint
INSERT OR IGNORE INTO mobile_page_layouts(user_id,workspace_id,data,version)
SELECT user_id,workspace_id,data,version FROM page_layouts;
