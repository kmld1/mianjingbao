ALTER TABLE "TrainingPlan" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'medium';
ALTER TABLE "TrainingPlan" ADD COLUMN "feedback" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TrainingPlan" ADD COLUMN "nextAction" TEXT NOT NULL DEFAULT '';

CREATE INDEX "TrainingPlan_priority_idx" ON "TrainingPlan"("priority");
