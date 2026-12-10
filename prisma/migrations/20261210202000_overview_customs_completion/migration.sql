-- Customs Kyiv wall-clock fields, stored without a timezone shift.
ALTER TABLE "DeclarationSummary" ADD COLUMN "customsCompletedAt" TIMESTAMP(3);
