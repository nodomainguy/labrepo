CREATE TABLE "pending_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"kind" text NOT NULL,
	"uploader_id" text NOT NULL,
	"target_owner_id" text NOT NULL,
	"work_id" integer NOT NULL,
	"friend_id" text,
	"filename" text NOT NULL,
	"sanitized_filename" text NOT NULL,
	"extension" text NOT NULL,
	"content_type" text NOT NULL,
	"expected_size_bytes" integer NOT NULL,
	"max_allowed_bytes" integer NOT NULL,
	"storage_key" text NOT NULL,
	"gdrive_folder_id" text NOT NULL,
	"existing_drive_file_id" text,
	"session_uri" text NOT NULL,
	"drive_file_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" text DEFAULT to_char(timezone('utc', now()), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL,
	"expires_at" text NOT NULL,
	CONSTRAINT "pending_uploads_kind_check" CHECK ("pending_uploads"."kind" IN ('work_file', 'share_file')),
	CONSTRAINT "pending_uploads_status_check" CHECK ("pending_uploads"."status" IN ('pending', 'completed', 'aborted', 'expired', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "gdrive_file_id" text;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_pending_uploads_uploader_status" ON "pending_uploads" USING btree ("uploader_id","status");--> statement-breakpoint
CREATE INDEX "idx_pending_uploads_batch" ON "pending_uploads" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "idx_pending_uploads_expires" ON "pending_uploads" USING btree ("expires_at");