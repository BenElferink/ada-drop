ALTER TABLE "airdrops" DROP CONSTRAINT "airdrops_status_tx_count_check";--> statement-breakpoint
ALTER TABLE "airdrops" ADD COLUMN "legacy" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_legacy_check" CHECK (NOT "airdrops"."legacy" OR ("airdrops"."tx_count" = 0 AND "airdrops"."recipient_count" = 0 AND "airdrops"."status" = 'completed'));--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_status_tx_count_check" CHECK (("airdrops"."status" = 'pending') = ("airdrops"."tx_count" = 0 AND NOT "airdrops"."legacy"));