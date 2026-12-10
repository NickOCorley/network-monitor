CREATE TABLE "internet_outages" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"detail" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "internet_samples" (
	"target_id" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ok" boolean NOT NULL,
	"latency_ms" real
);
--> statement-breakpoint
CREATE TABLE "internet_targets" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"role" text NOT NULL,
	"host" text NOT NULL,
	"query" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"last_ok" boolean,
	"last_latency_ms" real,
	"last_checked_at" timestamp with time zone,
	"last_error" text,
	"detail" text,
	"detail_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "internet_samples" ADD CONSTRAINT "internet_samples_target_id_internet_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."internet_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "internet_outages_started_at_index" ON "internet_outages" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "internet_samples_target_id_at_index" ON "internet_samples" USING btree ("target_id","at");--> statement-breakpoint
CREATE INDEX "internet_samples_at_index" ON "internet_samples" USING btree ("at");