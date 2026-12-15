ALTER TABLE `clinics` ADD COLUMN `kapso_phone_number_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `kapso_number_type` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `kapso_webhook_id` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `kapso_webhook_secret` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE `platform_settings` (
  `id` integer PRIMARY KEY NOT NULL,
  `monthly_price_cents` integer DEFAULT 49990 NOT NULL,
  `kapso_api_token` text DEFAULT '' NOT NULL,
  `kapso_token_updated_at` integer,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `platform_settings` (`id`, `monthly_price_cents`, `kapso_api_token`, `updated_at`) VALUES (1, 49990, '', 0);
