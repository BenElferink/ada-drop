-- #135: a new table only, safe with the code before #135. The write routes since #135 need it.
CREATE TABLE "write_rate_limits" (
	"bucket" text PRIMARY KEY NOT NULL,
	"window_start" timestamp (3) with time zone NOT NULL,
	"count" integer NOT NULL
);
