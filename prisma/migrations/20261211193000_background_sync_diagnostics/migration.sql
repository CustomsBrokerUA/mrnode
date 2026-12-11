-- Operational metadata only; existing checkpoints are not backfilled.
ALTER TABLE "BackgroundSyncState"
    ADD COLUMN "lastAttemptAt" TIMESTAMP(3),
    ADD COLUMN "lastAttemptKind" TEXT,
    ADD COLUMN "lastAttemptResult" TEXT;
