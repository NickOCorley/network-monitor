ALTER TABLE "devices" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD COLUMN "tag_mode" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "devices_tags_index" ON "devices" USING gin ("tags");