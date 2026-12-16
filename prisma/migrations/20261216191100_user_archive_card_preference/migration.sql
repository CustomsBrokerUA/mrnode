BEGIN;

CREATE TABLE "UserArchiveCardPreference" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "settings" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserArchiveCardPreference_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

COMMIT;
