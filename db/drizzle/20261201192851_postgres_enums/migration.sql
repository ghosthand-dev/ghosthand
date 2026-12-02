CREATE TYPE "cloud_host_status" AS ENUM('active', 'draining');--> statement-breakpoint
CREATE TYPE "cloud_phone_state" AS ENUM('stopped', 'starting', 'running', 'stopping');--> statement-breakpoint
CREATE TYPE "org_kind" AS ENUM('personal', 'team');--> statement-breakpoint
CREATE TYPE "org_member_role" AS ENUM('admin', 'member');--> statement-breakpoint
CREATE TYPE "subscription_kind" AS ENUM('pro', 'cloud_phone');--> statement-breakpoint
ALTER TABLE "org" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "org" ALTER COLUMN "kind" SET DATA TYPE "org_kind" USING "kind"::"org_kind";--> statement-breakpoint
ALTER TABLE "org" ALTER COLUMN "kind" SET DEFAULT 'personal'::"org_kind";--> statement-breakpoint
ALTER TABLE "org_member" ALTER COLUMN "role" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "org_member" ALTER COLUMN "role" SET DATA TYPE "org_member_role" USING "role"::"org_member_role";--> statement-breakpoint
ALTER TABLE "org_member" ALTER COLUMN "role" SET DEFAULT 'member'::"org_member_role";--> statement-breakpoint
ALTER TABLE "cloud_host" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cloud_host" ALTER COLUMN "status" SET DATA TYPE "cloud_host_status" USING "status"::"cloud_host_status";--> statement-breakpoint
ALTER TABLE "cloud_host" ALTER COLUMN "status" SET DEFAULT 'active'::"cloud_host_status";--> statement-breakpoint
ALTER TABLE "cloud_phone" ALTER COLUMN "state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cloud_phone" ALTER COLUMN "state" SET DATA TYPE "cloud_phone_state" USING "state"::"cloud_phone_state";--> statement-breakpoint
ALTER TABLE "cloud_phone" ALTER COLUMN "state" SET DEFAULT 'stopped'::"cloud_phone_state";--> statement-breakpoint
ALTER TABLE "subscription" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "subscription" ALTER COLUMN "kind" SET DATA TYPE "subscription_kind" USING "kind"::"subscription_kind";--> statement-breakpoint
ALTER TABLE "subscription" ALTER COLUMN "kind" SET DEFAULT 'pro'::"subscription_kind";