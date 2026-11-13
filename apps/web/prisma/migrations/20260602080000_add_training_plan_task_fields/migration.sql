ALTER TABLE "TrainingPlan" ADD COLUMN "sourceType" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "sourceId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "weaknessDimension" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "taskType" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "difficulty" TEXT NOT NULL DEFAULT 'medium';
ALTER TABLE "TrainingPlan" ADD COLUMN "completedAt" TEXT;
ALTER TABLE "TrainingPlan" ADD COLUMN "description" TEXT NOT NULL DEFAULT '';

CREATE INDEX "TrainingPlan_sourceType_idx" ON "TrainingPlan"("sourceType");
CREATE INDEX "TrainingPlan_taskType_idx" ON "TrainingPlan"("taskType");
