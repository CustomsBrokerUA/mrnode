-- Rehearsal-only DDL; intentionally not in prisma/migrations.
-- The previous ID is an address, not a live Declaration record.
CREATE UNIQUE INDEX "Declaration_companyId_id_permanent_rehearsal_key" ON "Declaration" ("companyId", "id");
CREATE TABLE "PermanentDeclarationLinkRehearsal" (
    "oldId" text PRIMARY KEY,
    "companyId" text NOT NULL,
    "canonicalId" text NOT NULL,
    CHECK ("oldId" <> "canonicalId"),
    FOREIGN KEY ("companyId", "canonicalId") REFERENCES "Declaration" ("companyId", "id") ON DELETE CASCADE
);
CREATE INDEX "PermanentDeclarationLinkRehearsal_target_idx"
    ON "PermanentDeclarationLinkRehearsal" ("companyId", "canonicalId");
