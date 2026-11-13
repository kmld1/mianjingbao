-- CreateTable
CREATE TABLE "PreparationCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "company" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "currentStage" TEXT NOT NULL DEFAULT 'analysis',
    "latestAnalysisId" TEXT NOT NULL DEFAULT '',
    "currentTaskId" TEXT NOT NULL DEFAULT '',
    "userId" TEXT NOT NULL,
    "resumeId" TEXT,
    "jdId" TEXT,
    CONSTRAINT "PreparationCase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PreparationCase_resumeId_fkey" FOREIGN KEY ("resumeId") REFERENCES "Resume" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PreparationCase_jdId_fkey" FOREIGN KEY ("jdId") REFERENCES "JobDescription" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "Analysis" ADD COLUMN "caseId" TEXT;

-- AlterTable
ALTER TABLE "TrainingPlan" ADD COLUMN "caseId" TEXT;

-- CreateIndex
CREATE INDEX "PreparationCase_userId_idx" ON "PreparationCase"("userId");

-- CreateIndex
CREATE INDEX "PreparationCase_status_idx" ON "PreparationCase"("status");

-- CreateIndex
CREATE INDEX "PreparationCase_company_idx" ON "PreparationCase"("company");

-- CreateIndex
CREATE INDEX "PreparationCase_role_idx" ON "PreparationCase"("role");

-- CreateIndex
CREATE INDEX "PreparationCase_jdId_idx" ON "PreparationCase"("jdId");

-- CreateIndex
CREATE INDEX "PreparationCase_resumeId_idx" ON "PreparationCase"("resumeId");

-- CreateIndex
CREATE INDEX "PreparationCase_updatedAt_idx" ON "PreparationCase"("updatedAt");

-- CreateIndex
CREATE INDEX "Analysis_caseId_idx" ON "Analysis"("caseId");

-- CreateIndex
CREATE INDEX "TrainingPlan_caseId_idx" ON "TrainingPlan"("caseId");
