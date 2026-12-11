CREATE TABLE "virtual_machines" (
	"id" serial PRIMARY KEY NOT NULL,
	"host_device_id" integer NOT NULL,
	"vm_id" text NOT NULL,
	"name" text NOT NULL,
	"state" text DEFAULT 'other' NOT NULL,
	"state_text" text DEFAULT '' NOT NULL,
	"status" text DEFAULT '' NOT NULL,
	"uptime_sec" bigint,
	"cpu_count" integer,
	"cpu_usage" real,
	"memory_assigned" bigint,
	"memory_startup" bigint,
	"memory_demand" bigint,
	"dynamic_memory" boolean,
	"generation" integer,
	"version" text,
	"heartbeat" text,
	"replication" text,
	"checkpoints" integer,
	"disk_bytes" bigint,
	"disk_max_bytes" bigint,
	"macs" text[] DEFAULT '{}'::text[] NOT NULL,
	"ips" text[] DEFAULT '{}'::text[] NOT NULL,
	"switches" text[] DEFAULT '{}'::text[] NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"guest_device_id" integer,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_ssh" ADD COLUMN "hyperv_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "device_ssh" ADD COLUMN "last_hyperv_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "device_ssh" ADD COLUMN "last_hyperv_ok" boolean;--> statement-breakpoint
ALTER TABLE "device_ssh" ADD COLUMN "last_hyperv_message" text;--> statement-breakpoint
ALTER TABLE "virtual_machines" ADD CONSTRAINT "virtual_machines_host_device_id_devices_id_fk" FOREIGN KEY ("host_device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "virtual_machines" ADD CONSTRAINT "virtual_machines_guest_device_id_devices_id_fk" FOREIGN KEY ("guest_device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "virtual_machines_host_device_id_vm_id_index" ON "virtual_machines" USING btree ("host_device_id","vm_id");--> statement-breakpoint
CREATE INDEX "virtual_machines_guest_device_id_index" ON "virtual_machines" USING btree ("guest_device_id");