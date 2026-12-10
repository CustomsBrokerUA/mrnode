-- Dismissal affects the recipient's inbox only; existing read state is preserved.
ALTER TABLE "Notification" ADD COLUMN "dismissedAt" TIMESTAMP(3);
