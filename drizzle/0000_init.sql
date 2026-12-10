CREATE TABLE "devices" (
	"id" serial PRIMARY KEY NOT NULL,
	"ip" text NOT NULL,
	"name" text,
	"hostname" text,
	"mac" text,
	"vendor" text,
	"kind" text DEFAULT 'unknown' NOT NULL,
	"kind_locked" boolean DEFAULT false NOT NULL,
	"os" text,
	"model" text,
	"firmware" text,
	"notes" text DEFAULT '' NOT NULL,
	"sources" text[] DEFAULT '{}'::text[] NOT NULL,
	"subnet_id" integer,
	"monitored" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"latency_ms" real,
	"status_changed_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snmp_profile_id" integer,
	"snmp_tried_at" timestamp with time zone,
	"snmp_polled_at" timestamp with time zone,
	"snmp_error" text,
	"sys_name" text,
	"sys_descr" text,
	"sys_location" text,
	"sys_contact" text,
	"sys_object_id" text,
	"uptime_sec" bigint,
	"ad_dn" text,
	"ad_seen_at" timestamp with time zone,
	"ad_last_logon_at" timestamp with time zone,
	"unifi_id" text,
	"unifi_state" text,
	"unifi_clients" integer,
	"unifi_seen_at" timestamp with time zone,
	"uplink_device_id" integer,
	"uplink_port" text,
	"uplink_seen_at" timestamp with time zone,
	CONSTRAINT "devices_ip_unique" UNIQUE("ip")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"device_id" integer,
	"label" text DEFAULT '' NOT NULL,
	"type" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"message" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fdb_entries" (
	"switch_device_id" integer NOT NULL,
	"mac" text NOT NULL,
	"vlan" integer,
	"if_index" integer,
	"port" text,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interface_samples" (
	"interface_id" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"in_bps" real,
	"out_bps" real
);
--> statement-breakpoint
CREATE TABLE "interfaces" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"if_index" integer NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"alias" text DEFAULT '' NOT NULL,
	"descr" text DEFAULT '' NOT NULL,
	"type" integer,
	"speed_mbps" integer,
	"mac" text,
	"admin_up" boolean,
	"oper_up" boolean,
	"in_octets" bigint,
	"out_octets" bigint,
	"in_errors" bigint,
	"out_errors" bigint,
	"in_bps" real,
	"out_bps" real,
	"polled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"name" text PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"ok" boolean,
	"message" text,
	"duration_ms" integer
);
--> statement-breakpoint
CREATE TABLE "ping_samples" (
	"device_id" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"latency_ms" real
);
--> statement-breakpoint
CREATE TABLE "snmp_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"version" text DEFAULT '2c' NOT NULL,
	"community" text DEFAULT '' NOT NULL,
	"username" text DEFAULT '' NOT NULL,
	"auth_protocol" text DEFAULT 'none' NOT NULL,
	"auth_key" text DEFAULT '' NOT NULL,
	"priv_protocol" text DEFAULT 'none' NOT NULL,
	"priv_key" text DEFAULT '' NOT NULL,
	"port" integer DEFAULT 161 NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subnets" (
	"id" serial PRIMARY KEY NOT NULL,
	"cidr" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"vlan" integer,
	"scan_enabled" boolean DEFAULT true NOT NULL,
	"scan_interval_min" integer DEFAULT 30 NOT NULL,
	"scan_requested_at" timestamp with time zone,
	"last_scan_at" timestamp with time zone,
	"last_scan_found" integer,
	"last_scan_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subnets_cidr_unique" UNIQUE("cidr")
);
--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_subnet_id_subnets_id_fk" FOREIGN KEY ("subnet_id") REFERENCES "public"."subnets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_snmp_profile_id_snmp_profiles_id_fk" FOREIGN KEY ("snmp_profile_id") REFERENCES "public"."snmp_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fdb_entries" ADD CONSTRAINT "fdb_entries_switch_device_id_devices_id_fk" FOREIGN KEY ("switch_device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interface_samples" ADD CONSTRAINT "interface_samples_interface_id_interfaces_id_fk" FOREIGN KEY ("interface_id") REFERENCES "public"."interfaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interfaces" ADD CONSTRAINT "interfaces_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ping_samples" ADD CONSTRAINT "ping_samples_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "devices_mac_index" ON "devices" USING btree ("mac");--> statement-breakpoint
CREATE INDEX "devices_status_index" ON "devices" USING btree ("status");--> statement-breakpoint
CREATE INDEX "devices_subnet_id_index" ON "devices" USING btree ("subnet_id");--> statement-breakpoint
CREATE INDEX "events_at_index" ON "events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "events_device_id_at_index" ON "events" USING btree ("device_id","at");--> statement-breakpoint
CREATE INDEX "fdb_entries_mac_index" ON "fdb_entries" USING btree ("mac");--> statement-breakpoint
CREATE INDEX "fdb_entries_switch_device_id_index" ON "fdb_entries" USING btree ("switch_device_id");--> statement-breakpoint
CREATE INDEX "interface_samples_interface_id_at_index" ON "interface_samples" USING btree ("interface_id","at");--> statement-breakpoint
CREATE INDEX "interface_samples_at_index" ON "interface_samples" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "interfaces_device_id_if_index_index" ON "interfaces" USING btree ("device_id","if_index");--> statement-breakpoint
CREATE INDEX "ping_samples_device_id_at_index" ON "ping_samples" USING btree ("device_id","at");--> statement-breakpoint
CREATE INDEX "ping_samples_at_index" ON "ping_samples" USING btree ("at");