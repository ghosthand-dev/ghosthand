-- The virtual iPhone add-on: its subscriptions and the Macs in its slots. Only new enum values;
-- the migrator runs every pending migration in one transaction, so none of them may use these.
ALTER TYPE "org_device_kind" ADD VALUE 'virtual_mac';--> statement-breakpoint
ALTER TYPE "subscription_kind" ADD VALUE 'virtual_iphone';