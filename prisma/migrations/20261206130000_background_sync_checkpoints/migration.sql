-- Add scheduler metadata only; do not rewrite or prune declarations.
CREATE TABLE "BackgroundSyncState" (
    "companyId" TEXT NOT NULL,
    "credentialVersion" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "nextRunAt" TIMESTAMP(3),
    "nextListAt" TIMESTAMP(3),
    "lastRecentAt" TIMESTAMP(3),
    "lastListKind" TEXT,
    "lastCompletedAt" TIMESTAMP(3),
    "blockedReason" TEXT,
    CONSTRAINT "BackgroundSyncState_pkey" PRIMARY KEY ("companyId")
);

CREATE TABLE "BackgroundSyncDay" (
    "companyId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "retryAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "BackgroundSyncDay_pkey" PRIMARY KEY ("companyId", "day")
);

CREATE TABLE "BackgroundSyncDetail" (
    "companyId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "priorityDay" TEXT NOT NULL,
    "retryAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "BackgroundSyncDetail_pkey" PRIMARY KEY ("companyId", "guid")
);

CREATE TABLE "BackgroundSyncGate" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "nextRequestAt" TIMESTAMP(3),
    "activeCompanyId" TEXT,
    CONSTRAINT "BackgroundSyncGate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BackgroundSyncState_nextRunAt_idx" ON "BackgroundSyncState"("nextRunAt");
CREATE INDEX "BackgroundSyncDetail_companyId_retryAt_priorityDay_idx" ON "BackgroundSyncDetail"("companyId", "retryAt", "priorityDay");

ALTER TABLE "BackgroundSyncState" ADD CONSTRAINT "BackgroundSyncState_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BackgroundSyncDay" ADD CONSTRAINT "BackgroundSyncDay_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "BackgroundSyncState"("companyId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BackgroundSyncDetail" ADD CONSTRAINT "BackgroundSyncDetail_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "BackgroundSyncState"("companyId") ON DELETE CASCADE ON UPDATE CASCADE;
