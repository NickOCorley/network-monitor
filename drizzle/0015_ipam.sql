CREATE TABLE "address_history" (
	"ip" text NOT NULL,
	"mac" text NOT NULL,
	"source" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ip_conflicts" (
	"id" serial PRIMARY KEY NOT NULL,
	"ip" text NOT NULL,
	"macs" text[] NOT NULL,
	"source" text NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "address_history_ip_mac_source_index" ON "address_history" USING btree ("ip","mac","source");--> statement-breakpoint
CREATE INDEX "address_history_mac_index" ON "address_history" USING btree ("mac");--> statement-breakpoint
CREATE INDEX "address_history_last_seen_at_index" ON "address_history" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "ip_conflicts_ip_index" ON "ip_conflicts" USING btree ("ip");--> statement-breakpoint
CREATE INDEX "ip_conflicts_resolved_at_index" ON "ip_conflicts" USING btree ("resolved_at");