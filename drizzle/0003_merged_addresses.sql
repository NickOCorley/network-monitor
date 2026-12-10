ALTER TABLE "devices" ADD COLUMN "merged_into_id" integer;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "no_merge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "devices_merged_into_id_index" ON "devices" USING btree ("merged_into_id");