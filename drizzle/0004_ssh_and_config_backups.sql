CREATE TABLE "config_backups" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"content" text NOT NULL,
	"hash" text NOT NULL,
	"bytes" integer NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_ssh" (
	"device_id" integer PRIMARY KEY NOT NULL,
	"port" integer DEFAULT 22 NOT NULL,
	"username" text DEFAULT '' NOT NULL,
	"password" text,
	"private_key" text,
	"passphrase" text,
	"enable_password" text,
	"host_key" text,
	"host_key_saved_at" timestamp with time zone,
	"backup_enabled" boolean DEFAULT false NOT NULL,
	"backup_commands" text DEFAULT '' NOT NULL,
	"last_backup_at" timestamp with time zone,
	"last_backup_ok" boolean,
	"last_backup_message" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "config_backups" ADD CONSTRAINT "config_backups_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_ssh" ADD CONSTRAINT "device_ssh_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "config_backups_device_id_at_index" ON "config_backups" USING btree ("device_id","at");