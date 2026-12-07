CREATE TABLE "RegistrationChallenge" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "invitationId" TEXT,
    "codeDigest" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sends" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "RegistrationChallenge_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RegistrationChallenge_email_key" ON "RegistrationChallenge"("email");
CREATE INDEX "RegistrationChallenge_expiresAt_idx" ON "RegistrationChallenge"("expiresAt");
ALTER TABLE "CompanyInvitation"
  ADD COLUMN "emailCodeAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "emailCodeSends" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "registrationVerifiedUserId" TEXT;
CREATE TABLE "RegistrationMailBudget" (
    "windowKey" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RegistrationMailBudget_pkey" PRIMARY KEY ("windowKey")
);
CREATE INDEX "RegistrationMailBudget_expiresAt_idx" ON "RegistrationMailBudget"("expiresAt");
