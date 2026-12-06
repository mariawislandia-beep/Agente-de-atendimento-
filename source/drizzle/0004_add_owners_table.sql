CREATE TABLE `owners` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`share_percent` integer DEFAULT 50 NOT NULL,
	`created_at` integer NOT NULL
);
