CREATE TYPE "cloud_proxy_provider" AS ENUM('mullvad');--> statement-breakpoint
CREATE TABLE "cloud_exit" (
	"id" text PRIMARY KEY,
	"environment" text NOT NULL,
	"host_slug" text NOT NULL,
	"account_id" text NOT NULL,
	"server" text NOT NULL,
	"unit" integer NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	CONSTRAINT "cloud_exit_host_key" UNIQUE("host_slug","id"),
	CONSTRAINT "cloud_exit_unit_key" UNIQUE("host_slug","unit")
);
--> statement-breakpoint
CREATE TABLE "cloud_proxy_account" (
	"id" text PRIMARY KEY,
	"environment" text NOT NULL,
	"provider" "cloud_proxy_provider" DEFAULT 'mullvad'::"cloud_proxy_provider" NOT NULL,
	"label" text NOT NULL,
	"provider_account_id" text NOT NULL,
	CONSTRAINT "cloud_proxy_account_environment_key" UNIQUE("id","environment"),
	CONSTRAINT "cloud_proxy_account_label_key" UNIQUE("environment","provider","label")
);
--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "exit_id" text;--> statement-breakpoint
ALTER TABLE "cloud_host" ADD CONSTRAINT "cloud_host_environment_key" UNIQUE("slug","environment");--> statement-breakpoint
CREATE UNIQUE INDEX "cloud_exit_default_idx" ON "cloud_exit" ("host_slug") WHERE "is_default";--> statement-breakpoint
CREATE INDEX "cloud_exit_account_idx" ON "cloud_exit" ("account_id");--> statement-breakpoint
CREATE INDEX "cloud_phone_exit_idx" ON "cloud_phone" ("exit_id");--> statement-breakpoint
ALTER TABLE "cloud_exit" ADD CONSTRAINT "cloud_exit_host_fk" FOREIGN KEY ("host_slug","environment") REFERENCES "cloud_host"("slug","environment") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cloud_exit" ADD CONSTRAINT "cloud_exit_account_fk" FOREIGN KEY ("account_id","environment") REFERENCES "cloud_proxy_account"("id","environment") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD CONSTRAINT "cloud_phone_exit_fk" FOREIGN KEY ("host_slug","exit_id") REFERENCES "cloud_exit"("host_slug","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD CONSTRAINT "cloud_phone_exit_pinned" CHECK ("exit_id" is null or "host_slug" is not null);