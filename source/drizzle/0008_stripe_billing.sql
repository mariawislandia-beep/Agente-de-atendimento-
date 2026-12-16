ALTER TABLE `clinics` ADD COLUMN `stripe_subscription_id` text;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `stripe_livemode` integer;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_secret_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_key_updated_at` integer;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_account_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_product_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_price_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_price_cents` integer;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_webhook_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_webhook_secret` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `platform_settings` ADD COLUMN `stripe_processed_event_ids` text DEFAULT '[]' NOT NULL;
