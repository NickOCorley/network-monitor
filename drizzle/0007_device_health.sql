CREATE TABLE "device_metrics" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"key" text NOT NULL,
	"group" text NOT NULL,
	"label" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"value" double precision,
	"unit" text,
	"used" double precision,
	"total" double precision,
	"status" text DEFAULT 'unknown' NOT NULL,
	"status_text" text DEFAULT '' NOT NULL,
	"polled_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "metric_samples" (
	"metric_id" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"value" double precision NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_metrics" ADD CONSTRAINT "device_metrics_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_samples" ADD CONSTRAINT "metric_samples_metric_id_device_metrics_id_fk" FOREIGN KEY ("metric_id") REFERENCES "public"."device_metrics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "device_metrics_device_id_key_index" ON "device_metrics" USING btree ("device_id","key");--> statement-breakpoint
CREATE INDEX "metric_samples_metric_id_at_index" ON "metric_samples" USING btree ("metric_id","at");--> statement-breakpoint
CREATE INDEX "metric_samples_at_index" ON "metric_samples" USING btree ("at");