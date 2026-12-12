CREATE TABLE "outages" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" integer,
	"check_id" integer,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "outages" ADD CONSTRAINT "outages_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outages" ADD CONSTRAINT "outages_check_id_service_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."service_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outages_device_id_started_at_index" ON "outages" USING btree ("device_id","started_at");--> statement-breakpoint
CREATE INDEX "outages_check_id_started_at_index" ON "outages" USING btree ("check_id","started_at");--> statement-breakpoint
CREATE INDEX "outages_started_at_index" ON "outages" USING btree ("started_at");--> statement-breakpoint
-- Past device outages from the event log (kept 90 days): each "down" with the "up" that ended it.
-- Ones still going are opened by the next round of pings, from the device's current status.
INSERT INTO "outages" ("device_id", "started_at", "ended_at")
SELECT d."device_id", d."at", u."at"
FROM "events" d
CROSS JOIN LATERAL (SELECT min(e."at") AS "at" FROM "events" e WHERE e."device_id" = d."device_id" AND e."type" = 'up' AND e."at" > d."at") u
WHERE d."type" = 'down' AND d."device_id" IS NOT NULL AND u."at" IS NOT NULL;
