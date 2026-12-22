CREATE TABLE "cloud_access" (
	"email" text PRIMARY KEY,
	"requested_at" timestamp with time zone,
	"invited_at" timestamp with time zone,
	CONSTRAINT "cloud_access_email_lower" CHECK ("email" = lower("email"))
);
