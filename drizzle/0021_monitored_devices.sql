CREATE TABLE "hidden_macs" (
	"mac" text PRIMARY KEY NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"hidden_by" text DEFAULT '' NOT NULL,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "monitor_override" boolean;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "hidden" text;--> statement-breakpoint
-- Devices someone turned monitoring off for keep that choice as an override; the rest follow the device-type rule (every type, until one is turned off).
UPDATE "devices" SET "monitor_override" = false WHERE "monitored" = false;
