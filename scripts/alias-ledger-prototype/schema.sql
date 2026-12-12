-- Prototype only: deliberately outside prisma/migrations. Existing paths do not use it.
-- Both the retained canonical declaration and each alias declaration stay untouched.
BEGIN;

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

COMMIT;
