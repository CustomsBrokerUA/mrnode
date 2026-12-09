-- Bring a database created from migration history in line with the declaration
-- projection schema. Production databases may already have these objects.
BEGIN;

ALTER TABLE "DeclarationSummary" ADD COLUMN IF NOT EXISTS "contractHolder" TEXT;

CREATE TABLE IF NOT EXISTS "DeclarationHsCode" (
    "id" TEXT NOT NULL,
    "declarationId" TEXT NOT NULL,
    "hsCode" TEXT NOT NULL,
    CONSTRAINT "DeclarationHsCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "DeclarationHsCode_declarationId_idx" ON "DeclarationHsCode"("declarationId");
CREATE INDEX IF NOT EXISTS "DeclarationHsCode_hsCode_idx" ON "DeclarationHsCode"("hsCode");
CREATE UNIQUE INDEX IF NOT EXISTS "DeclarationHsCode_declarationId_hsCode_key" ON "DeclarationHsCode"("declarationId", "hsCode");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'DeclarationHsCode_declarationId_fkey'
          AND conrelid = '"DeclarationHsCode"'::regclass
    ) THEN
        ALTER TABLE "DeclarationHsCode" ADD CONSTRAINT "DeclarationHsCode_declarationId_fkey"
            FOREIGN KEY ("declarationId") REFERENCES "Declaration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$$;

COMMIT;
