-- #135, step 2 of 2: run AFTER the code that creates rows only with their first verified tx is deployed
-- (0002 is safe at any time). Older code still inserts 'pending' rows, which this removes and forbids.
ALTER TABLE "airdrops" DROP CONSTRAINT "airdrops_status_check";--> statement-breakpoint
ALTER TABLE "airdrops" DROP CONSTRAINT "airdrops_status_tx_count_check";--> statement-breakpoint
ALTER TABLE "airdrops" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
-- Pending rows never had a verified tx and were never listed.
DELETE FROM "airdrops" WHERE "status" = 'pending' AND NOT "legacy" AND "tx_count" = 0;--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_status_check" CHECK (status IN ('active', 'completed'));--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_status_tx_count_check" CHECK ("airdrops"."legacy" OR "airdrops"."tx_count" > 0);