CREATE TABLE "captures" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"iface" text NOT NULL,
	"filter" text DEFAULT '' NOT NULL,
	"snaplen" integer DEFAULT 512 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
