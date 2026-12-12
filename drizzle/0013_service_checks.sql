CREATE TABLE "service_checks" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"target" text DEFAULT '' NOT NULL,
	"port" integer,
	"query" text DEFAULT '' NOT NULL,
	"expect" text DEFAULT '' NOT NULL,
	"statuses" text DEFAULT '200-399' NOT NULL,
	"verify_tls" boolean DEFAULT false NOT NULL,
	"interval_sec" integer DEFAULT 60 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"status_changed_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_latency_ms" real,
	"last_error" text,
	"last_detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "service_samples" (
	"check_id" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ok" boolean NOT NULL,
	"latency_ms" real
);
--> statement-breakpoint
ALTER TABLE "service_checks" ADD CONSTRAINT "service_checks_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_samples" ADD CONSTRAINT "service_samples_check_id_service_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."service_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_checks_device_id_index" ON "service_checks" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "service_samples_check_id_at_index" ON "service_samples" USING btree ("check_id","at");--> statement-breakpoint
CREATE INDEX "service_samples_at_index" ON "service_samples" USING btree ("at");