-- Staging rehearsal only; planned for an independently approved empty migration.
-- No launch, links, configuration or production writes are included here.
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
