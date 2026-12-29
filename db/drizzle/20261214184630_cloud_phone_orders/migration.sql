ALTER TABLE "cloud_phone" ADD COLUMN "environment" text;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "buyer_user_id" text;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "queued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "customer_queued_email_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "operator_email_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD COLUMN "ready_email_at" timestamp with time zone;--> statement-breakpoint
DROP INDEX "cloud_phone_org_unpaid_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "cloud_phone_org_unpaid_unique" ON "cloud_phone" ("org_id","environment") WHERE "subscription_id" is null;--> statement-breakpoint
ALTER TABLE "cloud_phone" ADD CONSTRAINT "cloud_phone_buyer_user_id_user_id_fkey" FOREIGN KEY ("buyer_user_id") REFERENCES "user"("id") ON DELETE SET NULL;