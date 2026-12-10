BEGIN;
-- CreateTable
CREATE TABLE "UserExcelPreference" (
    "userId" TEXT NOT NULL,
    "columns" TEXT[],
    "order" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserExcelPreference_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "UserExcelPreference" ADD CONSTRAINT "UserExcelPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
