ALTER TABLE "users" ADD COLUMN "gdrive_backup_frequency" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_last_backup_at" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_last_backup_status" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_last_backup_error" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_last_backup_file_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_last_backup_size_bytes" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_next_backup_at" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gdrive_restore_prompt_pending" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_gdrive_backup_frequency_check" CHECK ("users"."gdrive_backup_frequency" IN ('manual', 'daily', 'weekly', 'monthly'));