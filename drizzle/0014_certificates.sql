CREATE TABLE "certificates" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"names" text[] DEFAULT '{}'::text[] NOT NULL,
	"issuer" text DEFAULT '' NOT NULL,
	"self_signed" boolean DEFAULT false NOT NULL,
	"name_ok" boolean,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone NOT NULL,
	"fingerprint" text NOT NULL,
	"warned_days" integer,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "certificates" ADD CONSTRAINT "certificates_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "certificates_host_port_index" ON "certificates" USING btree ("host","port");--> statement-breakpoint
CREATE INDEX "certificates_device_id_index" ON "certificates" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "certificates_valid_to_index" ON "certificates" USING btree ("valid_to");