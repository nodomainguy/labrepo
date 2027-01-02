ALTER TABLE "ba_user" ADD COLUMN "username" text;--> statement-breakpoint
ALTER TABLE "ba_user" ADD COLUMN "display_username" text;--> statement-breakpoint
ALTER TABLE "ba_user" ADD CONSTRAINT "ba_user_username_unique" UNIQUE("username");