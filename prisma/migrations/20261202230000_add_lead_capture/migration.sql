-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "leadCaptureEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "leadCaptureEmailPrompt" TEXT,
ADD COLUMN     "leadCaptureNamePrompt" TEXT,
ADD COLUMN     "leadCapturePhonePrompt" TEXT,
ADD COLUMN     "leadCaptureListIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- CreateTable
CREATE TABLE "LeadCapture" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "instagramAccountId" TEXT NOT NULL,
    "igUserId" TEXT NOT NULL,
    "step" TEXT NOT NULL DEFAULT 'EMAIL',
    "invalidAttempts" INTEGER NOT NULL DEFAULT 0,
    "lastMessageId" TEXT,
    "email" TEXT,
    "name" TEXT,
    "phone" TEXT,
    "listmonkStatus" TEXT,
    "listmonkError" TEXT,
    "listmonkId" INTEGER,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadCapture_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LeadCapture_automationId_igUserId_key" ON "LeadCapture"("automationId", "igUserId");

-- CreateIndex
CREATE INDEX "LeadCapture_instagramAccountId_igUserId_idx" ON "LeadCapture"("instagramAccountId", "igUserId");

-- CreateIndex
CREATE INDEX "LeadCapture_workspaceId_idx" ON "LeadCapture"("workspaceId");

-- AddForeignKey
ALTER TABLE "LeadCapture" ADD CONSTRAINT "LeadCapture_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
