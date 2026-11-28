ALTER TABLE "bot_instances" ADD COLUMN "telegram_menu_button_mode" text;--> statement-breakpoint
ALTER TABLE "bot_instances" ADD COLUMN "mini_app_in_main_menu" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_instances" ADD CONSTRAINT "bot_instances_telegram_menu_mode_check" CHECK (telegram_menu_button_mode IS NULL OR telegram_menu_button_mode IN ('MINI_APP', 'COMMANDS'));