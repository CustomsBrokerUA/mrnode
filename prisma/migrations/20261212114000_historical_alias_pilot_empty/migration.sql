-- Empty ledger/control only. Does not enable the pilot, backfill, or change any declaration.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
-- Prototype only: deliberately outside prisma/migrations. Existing paths do not use it.
-- Both the retained canonical declaration and each alias declaration stay untouched.

CREATE UNIQUE INDEX "Declaration_companyId_id_alias_scope_key"
  ON "Declaration" ("companyId", "id");

CREATE TABLE "DeclarationAliasLedger" (
  "companyId" text NOT NULL,
  "declarationId" text NOT NULL,
  "isAlias" boolean NOT NULL,
  "canonicalId" text,
  -- A composite foreign key can reference canonical nodes but never alias nodes.
  "targetIsAlias" boolean GENERATED ALWAYS AS
    (CASE WHEN "canonicalId" IS NOT NULL THEN false ELSE NULL END) STORED,
  "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("companyId", "declarationId"),
  UNIQUE ("companyId", "declarationId", "isAlias"),
  CHECK (
    ("isAlias" AND "canonicalId" IS NOT NULL AND "canonicalId" <> "declarationId")
    OR (NOT "isAlias" AND "canonicalId" IS NULL)
  ),
  FOREIGN KEY ("companyId", "declarationId")
    REFERENCES "Declaration" ("companyId", "id") ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY ("companyId", "canonicalId", "targetIsAlias")
    REFERENCES "DeclarationAliasLedger" ("companyId", "declarationId", "isAlias")
    ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX "DeclarationAliasLedger_target_idx"
  ON "DeclarationAliasLedger" ("companyId", "canonicalId", "targetIsAlias");

CREATE TABLE "HistoricalAliasPilotControl" (
  id text PRIMARY KEY DEFAULT 'current' CHECK (id = 'current'),
  "companyId" text NOT NULL REFERENCES "Company" (id) ON DELETE CASCADE,
  "ownerUserId" text NOT NULL REFERENCES "User" (id) ON DELETE CASCADE,
  "approvedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" timestamptz NOT NULL,
  "stoppedAt" timestamptz,
  "pairCount" integer NOT NULL CHECK ("pairCount" BETWEEN 1 AND 32),
  CHECK ("expiresAt" > "approvedAt" AND "expiresAt" <= "approvedAt" + interval '48 hours')
);
COMMIT;
