-- SaaS 3.0 Phase 4：求职作战计划（Mission / MissionStep，纯新增，不影响旧数据）

-- 创建 Mission 表：每用户每日一条作战计划（date 为 UTC 日期键，与训练中心一致）
CREATE TABLE "Mission" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "completion" INTEGER NOT NULL DEFAULT 0,
    "meta" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "Mission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- 创建 MissionStep 表：作战计划步骤（taskId 可关联 TrainingPlan，可为空）
CREATE TABLE "MissionStep" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "missionId" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL DEFAULT 'training',
    "taskId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "meta" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "MissionStep_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "Mission" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Mission_userId_date_key" ON "Mission"("userId", "date");
CREATE INDEX "Mission_userId_idx" ON "Mission"("userId");
CREATE INDEX "MissionStep_missionId_idx" ON "MissionStep"("missionId");

-- 回滚：
-- DROP TABLE "MissionStep";
-- DROP TABLE "Mission";
