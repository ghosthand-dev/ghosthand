ALTER TABLE "cloud_phone" ADD COLUMN "phone_credential_id" uuid DEFAULT gen_random_uuid();
--> statement-breakpoint
CREATE FUNCTION revoke_transferred_phone_credential() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.phone_credential_id := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER revoke_transferred_phone_credential BEFORE UPDATE OF org_id ON cloud_phone
  FOR EACH ROW WHEN (OLD.org_id IS DISTINCT FROM NEW.org_id)
  EXECUTE FUNCTION revoke_transferred_phone_credential();
