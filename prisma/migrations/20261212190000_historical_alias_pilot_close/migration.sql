BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

-- Keep the singleton receipt if the owner account is removed mid-pilot.
ALTER TABLE "HistoricalAliasPilotControl"
  DROP CONSTRAINT "HistoricalAliasPilotControl_ownerUserId_fkey",
  ALTER COLUMN "ownerUserId" DROP NOT NULL,
  ADD FOREIGN KEY ("ownerUserId") REFERENCES "User" (id) ON DELETE SET NULL,
  ADD COLUMN "endReason" text CHECK ("endReason" IN ('manual', 'expired', 'owner-access-ended'));

CREATE FUNCTION mrnode_close_historical_alias_pilot(p_company text, p_manual boolean)
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $close$
DECLARE
    pilot "HistoricalAliasPilotControl"%ROWTYPE;
    reason text;
    removed integer;
BEGIN
    -- Same lock order as activation; declaration mutations hold the company gate.
    PERFORM pg_advisory_xact_lock(hashtextextended('mrnode:historical-alias:operator', 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('mrnode:declarations:' || p_company, 0));
    SELECT * INTO pilot FROM "HistoricalAliasPilotControl"
      WHERE id = 'current' AND "companyId" = p_company FOR UPDATE;
    IF NOT FOUND OR pilot."endReason" IS NOT NULL THEN RETURN NULL; END IF;
    IF p_manual OR pilot."stoppedAt" IS NOT NULL THEN
        reason := 'manual';
    ELSIF pilot."expiresAt" <= clock_timestamp() THEN
        reason := 'expired';
    ELSIF NOT EXISTS (
        SELECT 1 FROM "UserCompany" m
        WHERE m."companyId" = p_company AND m."userId" = pilot."ownerUserId"
          AND m.role = 'OWNER' AND m."isActive"
    ) THEN
        reason := 'owner-access-ended';
    ELSE
        RETURN NULL;
    END IF;

    -- Activation requires a globally empty ledger and inserts precisely one
    -- canonical per alias for the sole pilot. Fail closed on unexpected scope
    -- or shape; an exception rolls back the receipt and both deletes together.
    IF EXISTS (SELECT 1 FROM "DeclarationAliasLedger" WHERE "companyId" <> p_company)
       OR (SELECT count(DISTINCT "canonicalId") FROM "DeclarationAliasLedger"
           WHERE "companyId" = p_company AND "isAlias") <> pilot."pairCount" THEN
        RAISE EXCEPTION 'Historical alias pilot ledger scope or shape differs';
    END IF;
    DELETE FROM "DeclarationAliasLedger" WHERE "companyId" = p_company AND "isAlias";
    GET DIAGNOSTICS removed = ROW_COUNT;
    IF removed <> pilot."pairCount" THEN RAISE EXCEPTION 'Historical alias pilot alias count differs'; END IF;
    DELETE FROM "DeclarationAliasLedger" WHERE "companyId" = p_company AND NOT "isAlias";
    GET DIAGNOSTICS removed = ROW_COUNT;
    IF removed <> pilot."pairCount" THEN RAISE EXCEPTION 'Historical alias pilot canonical count differs'; END IF;

    UPDATE "HistoricalAliasPilotControl"
      SET "endReason" = reason, "stoppedAt" = coalesce("stoppedAt", clock_timestamp())
      WHERE id = 'current' AND "companyId" = p_company;
    RETURN pilot."pairCount";
END;
$close$;
REVOKE ALL ON FUNCTION mrnode_close_historical_alias_pilot(text, boolean) FROM PUBLIC;
COMMIT;
