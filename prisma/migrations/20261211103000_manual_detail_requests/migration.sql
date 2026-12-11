-- Existing automatic entries keep null provenance and unchanged behavior.
ALTER TABLE "BackgroundSyncDetail" ADD COLUMN "requestedBy" TEXT, ADD COLUMN "requestedAt" TIMESTAMP(3);
ALTER TABLE "BackgroundSyncState" ADD COLUMN "lastManualDetailRequestAt" TIMESTAMP(3);
