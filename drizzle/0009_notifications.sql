CREATE TABLE "notification_channels" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"recipients" text DEFAULT '' NOT NULL,
	"url" text,
	"format" text DEFAULT 'json' NOT NULL,
	"types" text[] DEFAULT '{down,up,health}'::text[] NOT NULL,
	"min_severity" text DEFAULT 'info' NOT NULL,
	"group_sec" integer DEFAULT 60 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_event_id" integer DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_ok" boolean,
	"last_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
