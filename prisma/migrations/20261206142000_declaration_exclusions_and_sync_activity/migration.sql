CREATE TABLE "DeletedDeclaration" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customsId" TEXT,
    "mrn" TEXT,
    "archiveDate" TIMESTAMP(3) NOT NULL,
    "archiveStatus" TEXT NOT NULL DEFAULT 'PROCESSING',
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedBy" TEXT NOT NULL,
    CONSTRAINT "DeletedDeclaration_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DeletedDeclaration_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DeletedDeclaration_companyId_customsId_key" ON "DeletedDeclaration"("companyId", "customsId");
CREATE UNIQUE INDEX "DeletedDeclaration_companyId_mrn_key" ON "DeletedDeclaration"("companyId", "mrn");
CREATE INDEX "DeletedDeclaration_companyId_deletedAt_id_idx" ON "DeletedDeclaration"("companyId", "deletedAt", "id");

CREATE TABLE "BackgroundSyncActivity" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "toDay" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "received" INTEGER NOT NULL,
    "added" INTEGER NOT NULL,
    "updated" INTEGER NOT NULL,
    "skippedDeleted" INTEGER NOT NULL,
    CONSTRAINT "BackgroundSyncActivity_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BackgroundSyncActivity_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "BackgroundSyncActivity_companyId_checkedAt_id_idx" ON "BackgroundSyncActivity"("companyId", "checkedAt", "id");
