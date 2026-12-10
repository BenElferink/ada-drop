-- #135, step 1 of 2: safe to run before or after the deploy (a new table only).
CREATE TABLE "write_rate_limits" (
	"bucket" text PRIMARY KEY NOT NULL,
	"window_start" timestamp (3) with time zone NOT NULL,
	"count" integer NOT NULL
);
