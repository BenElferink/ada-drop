CREATE TABLE "write_rate_limits" (
	"bucket" text PRIMARY KEY NOT NULL,
	"window_start" timestamp (3) with time zone NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "airdrops" DROP CONSTRAINT "airdrops_status_check";--> statement-breakpoint
ALTER TABLE "airdrops" DROP CONSTRAINT "airdrops_status_tx_count_check";--> statement-breakpoint
ALTER TABLE "airdrops" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
-- #135: rows are created only with their first verified tx. Pending rows never had one and were never listed.
DELETE FROM "airdrops" WHERE "status" = 'pending' AND NOT "legacy" AND "tx_count" = 0;--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_status_check" CHECK (status IN ('active', 'completed'));--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_status_tx_count_check" CHECK ("airdrops"."legacy" OR "airdrops"."tx_count" > 0);