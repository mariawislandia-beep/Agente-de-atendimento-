ALTER TABLE `clinics` ADD COLUMN `kapso_api_token` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `whatsapp_status` text DEFAULT 'nao_conectado' NOT NULL;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `whatsapp_number` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `clinics` ADD COLUMN `whatsapp_connected_at` integer;
