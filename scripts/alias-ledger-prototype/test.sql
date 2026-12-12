-- Run only inside a disposable PostgreSQL database.
\set ON_ERROR_STOP on
CREATE SCHEMA ledger_fixture;
SET search_path = ledger_fixture, pg_catalog;
CREATE TABLE "Declaration" ("id" text PRIMARY KEY, "companyId" text NOT NULL);
INSERT INTO "Declaration" VALUES
  ('retained','company-a'), ('copy','company-a'), ('another-copy','company-a'),
  ('spare','company-a'), ('foreign','company-b'), ('other-canonical','company-b');
-- Test the identical DDL in a disposable schema to avoid persistent effects.
\ir schema.sql

-- A test procedure executes each rejected attempt in a subtransaction.
CREATE FUNCTION pg_temp.expect_reject(statement text, reason text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Accepted invalid statement: %', statement;
EXCEPTION WHEN check_violation OR foreign_key_violation OR unique_violation OR restrict_violation THEN
  IF NOT (SQLSTATE = ANY (string_to_array(reason, ','))) THEN RAISE; END IF;
END;
$$;

INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
VALUES ('company-a','retained',false,NULL), ('company-b','other-canonical',false,NULL);
INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
VALUES ('company-a','copy',true,'retained'), ('company-a','another-copy',true,'retained');

SELECT pg_temp.expect_reject($$INSERT INTO "DeclarationAliasLedger"
  ("companyId","declarationId","isAlias","canonicalId") VALUES ('company-a','spare',true,'spare')$$,'23514');
SELECT pg_temp.expect_reject($$INSERT INTO "DeclarationAliasLedger"
  ("companyId","declarationId","isAlias","canonicalId") VALUES ('company-a','spare',true,'copy')$$,'23503');
SELECT pg_temp.expect_reject($$INSERT INTO "DeclarationAliasLedger"
  ("companyId","declarationId","isAlias","canonicalId") VALUES ('company-a','spare',true,'other-canonical')$$,'23503');
SELECT pg_temp.expect_reject($$INSERT INTO "DeclarationAliasLedger"
  ("companyId","declarationId","isAlias","canonicalId") VALUES ('company-a','foreign',true,'retained')$$,'23503');
SELECT pg_temp.expect_reject($$INSERT INTO "DeclarationAliasLedger"
  ("companyId","declarationId","isAlias","canonicalId") VALUES ('company-a','copy',true,'retained')$$,'23505');
SELECT pg_temp.expect_reject($$UPDATE "DeclarationAliasLedger" SET "isAlias"=true, "canonicalId"='copy'
  WHERE "declarationId"='retained'$$,'23001,23503');
SELECT pg_temp.expect_reject($$DELETE FROM "Declaration" WHERE "id"='retained'$$,'23001,23503');
SELECT pg_temp.expect_reject($$DELETE FROM "Declaration" WHERE "id"='copy'$$,'23001,23503');
SELECT pg_temp.expect_reject($$UPDATE "Declaration" SET "companyId"='company-b' WHERE "id"='copy'$$,'23001,23503');

BEGIN;
DELETE FROM "DeclarationAliasLedger" WHERE "isAlias";
DELETE FROM "DeclarationAliasLedger" WHERE NOT "isAlias";
DO $$ BEGIN
  IF (SELECT count(*) FROM "Declaration") <> 6 OR EXISTS (SELECT FROM "DeclarationAliasLedger") THEN
    RAISE EXCEPTION 'Rollback of aliases must preserve every declaration';
  END IF;
END $$;
ROLLBACK;
