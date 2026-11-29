ALTER TABLE "panel_setting_values" DROP CONSTRAINT "panel_setting_values_key_check";--> statement-breakpoint
ALTER TABLE "panel_setting_values" ADD CONSTRAINT "panel_setting_values_key_check" CHECK (setting_key IN ('panel.rickpanel.customer_blocks', 'panel.connection_files.caption_mode', 'panel.connection_files.caption_template', 'panel.connection_files.caption_placement')) NOT VALID;
