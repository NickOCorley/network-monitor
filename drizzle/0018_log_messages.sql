CREATE TABLE "log_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"device_id" integer,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"severity" smallint NOT NULL,
	"facility" smallint,
	"host" text,
	"app" text,
	"message" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "log_messages" ADD CONSTRAINT "log_messages_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "log_messages_at_index" ON "log_messages" USING btree ("at");--> statement-breakpoint
CREATE INDEX "log_messages_device_id_at_index" ON "log_messages" USING btree ("device_id","at");--> statement-breakpoint
CREATE INDEX "log_messages_source_at_index" ON "log_messages" USING btree ("source","at");