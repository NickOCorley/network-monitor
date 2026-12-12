ALTER TABLE "interfaces" ADD COLUMN "in_discards" bigint;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "out_discards" bigint;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "in_pkts" bigint;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "out_pkts" bigint;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "last_change" bigint;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "duplex" text;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "watch" boolean;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "oper_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "change_times" timestamp with time zone[] DEFAULT '{}'::timestamptz[] NOT NULL;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "flapping" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "util_high_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "util_alerted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "errors_alerted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "discards_alerted" boolean DEFAULT false NOT NULL;