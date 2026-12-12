CREATE TABLE `torbox_torrents` (
	`info_hash` text PRIMARY KEY,
	`torbox_id` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `configuration` ADD `download_target` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `configuration` ADD `torbox_api_key` text;