ALTER TABLE `owners` ADD COLUMN `email` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `owners` ADD COLUMN `password_hash` text DEFAULT '' NOT NULL;
