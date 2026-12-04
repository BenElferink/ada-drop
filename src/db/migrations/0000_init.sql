CREATE TABLE "airdrop_recipients" (
	"tx_hash" text NOT NULL,
	"stake_key" text NOT NULL,
	"airdrop_id" text NOT NULL,
	"qty" numeric NOT NULL,
	CONSTRAINT "airdrop_recipients_pk" PRIMARY KEY("tx_hash","stake_key"),
	CONSTRAINT "airdrop_recipients_qty_check" CHECK (qty >= 0 AND qty < 'Infinity' AND qty <> 'NaN' AND qty = trunc(qty))
);
--> statement-breakpoint
CREATE TABLE "airdrop_txs" (
	"tx_hash" text PRIMARY KEY NOT NULL,
	"airdrop_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"recipient_count" integer NOT NULL,
	"total_qty" numeric NOT NULL,
	CONSTRAINT "airdrop_txs_tx_hash_airdrop_id_key" UNIQUE("tx_hash","airdrop_id"),
	CONSTRAINT "airdrop_txs_total_qty_check" CHECK (total_qty >= 0 AND total_qty < 'Infinity' AND total_qty <> 'NaN' AND total_qty = trunc(total_qty)),
	CONSTRAINT "airdrop_txs_recipient_count_check" CHECK ("airdrop_txs"."recipient_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "airdrops" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"creator_stake_key" text NOT NULL,
	"token_id" text NOT NULL,
	"method" text,
	"total_qty" numeric DEFAULT '0' NOT NULL,
	"recipient_count" integer DEFAULT 0 NOT NULL,
	"tx_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "airdrops_method_check" CHECK (method IN ('holders', 'delegators', 'custom')),
	CONSTRAINT "airdrops_status_check" CHECK (status IN ('pending', 'active', 'completed')),
	CONSTRAINT "airdrops_total_qty_check" CHECK (total_qty >= 0 AND total_qty < 'Infinity' AND total_qty <> 'NaN' AND total_qty = trunc(total_qty)),
	CONSTRAINT "airdrops_counts_check" CHECK ("airdrops"."recipient_count" >= 0 AND "airdrops"."tx_count" >= 0),
	CONSTRAINT "airdrops_status_tx_count_check" CHECK (("airdrops"."status" = 'pending') = ("airdrops"."tx_count" = 0))
);
--> statement-breakpoint
CREATE TABLE "tokens" (
	"token_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"ticker" text DEFAULT '' NOT NULL,
	"decimals" integer DEFAULT 0 NOT NULL,
	"thumb" text DEFAULT '' NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tokens_decimals_check" CHECK ("tokens"."decimals" BETWEEN 0 AND 255)
);
--> statement-breakpoint
ALTER TABLE "airdrop_recipients" ADD CONSTRAINT "airdrop_recipients_tx_fk" FOREIGN KEY ("tx_hash","airdrop_id") REFERENCES "public"."airdrop_txs"("tx_hash","airdrop_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airdrop_txs" ADD CONSTRAINT "airdrop_txs_airdrop_id_airdrops_id_fk" FOREIGN KEY ("airdrop_id") REFERENCES "public"."airdrops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "airdrops" ADD CONSTRAINT "airdrops_token_id_tokens_token_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."tokens"("token_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "airdrop_recipients_stake_key_idx" ON "airdrop_recipients" USING btree ("stake_key");--> statement-breakpoint
CREATE INDEX "airdrop_recipients_airdrop_id_idx" ON "airdrop_recipients" USING btree ("airdrop_id","tx_hash","stake_key");--> statement-breakpoint
CREATE INDEX "airdrop_txs_airdrop_id_idx" ON "airdrop_txs" USING btree ("airdrop_id","created_at","tx_hash");--> statement-breakpoint
CREATE INDEX "airdrops_created_at_idx" ON "airdrops" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "airdrops_creator_stake_key_idx" ON "airdrops" USING btree ("creator_stake_key");--> statement-breakpoint
CREATE INDEX "airdrops_token_id_idx" ON "airdrops" USING btree ("token_id");