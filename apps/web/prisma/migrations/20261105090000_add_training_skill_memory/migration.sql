-- AlterTable
ALTER TABLE "EvidenceChain" ADD COLUMN "memoryStatus" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "EvidenceChain" ADD COLUMN "userCorrectedAt" DATETIME;
ALTER TABLE "EvidenceChain" ADD COLUMN "userNote" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX "EvidenceChain_userId_memoryStatus_idx" ON "EvidenceChain"("userId", "memoryStatus");

-- AlterTable
ALTER TABLE "TrainingPlan" ADD COLUMN "skillKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "questionKind" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "questionText" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "sourceObservationId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "rubricKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "rubricVersion" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "parentTaskId" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX "TrainingPlan_userId_skillKey_idx" ON "TrainingPlan"("userId", "skillKey");