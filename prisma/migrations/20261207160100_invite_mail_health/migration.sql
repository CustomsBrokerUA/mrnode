CREATE TABLE "InviteMailHealth" (
    "id" TEXT NOT NULL,
    "subject" TEXT,
    "probeStartedAt" TIMESTAMP(3),
    "probeAcceptedAt" TIMESTAMP(3),
    "observedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "incident" TEXT,
    "lastDeliveredAt" TIMESTAMP(3),
    CONSTRAINT "InviteMailHealth_pkey" PRIMARY KEY ("id")
);
