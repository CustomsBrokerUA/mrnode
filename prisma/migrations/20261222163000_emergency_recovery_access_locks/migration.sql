-- Normal installations keep NULL. Quarantine explicitly sets the lock.
ALTER TABLE "User" ADD COLUMN "recoveryLockedAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN "recoveryLockedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD CONSTRAINT "User_emergency_recovery_locked" CHECK (
  "recoveryLockedAt" IS NULL OR (
    "passwordHash" IS NULL AND "role" = 'BROKER' AND
    "companyId" IS NULL AND "activeCompanyId" IS NULL
  )
);
ALTER TABLE "Company" ADD CONSTRAINT "Company_emergency_recovery_locked" CHECK (
  "recoveryLockedAt" IS NULL OR (NOT "isActive" AND "customsToken" IS NULL)
);
-- Ordinary membership mutation cannot reactivate a historical access while
-- either independently re-confirmed party remains locked. No external calls.
CREATE FUNCTION public.mrnode_recovery_membership_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW."isActive" AND (
    EXISTS(SELECT 1 FROM public."User" WHERE id=NEW."userId" AND "recoveryLockedAt" IS NOT NULL)
    OR EXISTS(SELECT 1 FROM public."Company" WHERE id=NEW."companyId" AND "recoveryLockedAt" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Emergency identity or company reapproval required' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mrnode_recovery_membership_guard
BEFORE INSERT OR UPDATE ON "UserCompany"
FOR EACH ROW EXECUTE FUNCTION public.mrnode_recovery_membership_guard();
