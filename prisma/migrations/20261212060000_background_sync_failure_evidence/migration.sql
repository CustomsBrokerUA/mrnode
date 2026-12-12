ALTER TABLE "BackgroundSyncState"
ADD COLUMN "lastAttemptOrigin" TEXT,
ADD COLUMN "lastAttemptHttpStatus" INTEGER;
