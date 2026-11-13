-- 目标岗位模型：用户求职方向（独立于 PreparationCase 执行单元）。
-- 允许多条记录，查询取 status=active 的最新一条；status: active/paused/achieved。
-- 回滚：DROP TABLE "CareerGoal";

-- CreateTable
CREATE TABLE "CareerGoal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "targetRole" TEXT NOT NULL,
    "targetCompany" TEXT NOT NULL DEFAULT '',
    "targetIndustry" TEXT NOT NULL DEFAULT '',
    "deadline" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'active',
    CONSTRAINT "CareerGoal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "CareerGoal_userId_status_idx" ON "CareerGoal"("userId", "status");

-- CreateIndex
CREATE INDEX "CareerGoal_createdAt_idx" ON "CareerGoal"("createdAt");
