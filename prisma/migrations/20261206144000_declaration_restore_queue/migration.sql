CREATE TABLE "DeclarationRestoreJob" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "deletionId" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "mrn" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "notBefore" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseId" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "DeclarationRestoreJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DeclarationRestoreJob_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeclarationRestoreJob_status_check" CHECK ("status" IN ('queued', 'running', 'failed', 'restored'))
);
CREATE UNIQUE INDEX "DeclarationRestoreJob_deletionId_key" ON "DeclarationRestoreJob"("deletionId");
CREATE INDEX "DeclarationRestoreJob_status_notBefore_id_idx" ON "DeclarationRestoreJob"("status","notBefore","id");
CREATE INDEX "DeclarationRestoreJob_status_leaseUntil_idx" ON "DeclarationRestoreJob"("status","leaseUntil");
CREATE INDEX "DeclarationRestoreJob_companyId_updatedAt_id_idx" ON "DeclarationRestoreJob"("companyId","updatedAt","id");
