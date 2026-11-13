-- SaaS 3.0 Phase 1：AI 职业教练策略（纯新增，不影响旧数据）

-- 创建 CareerStrategy 表：每用户一条最新求职策略（生成即覆盖）
CREATE TABLE "CareerStrategy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "goalId" TEXT NOT NULL DEFAULT '',
    "competitiveness" INTEGER NOT NULL DEFAULT 0,
    "strengths" TEXT NOT NULL DEFAULT '[]',
    "weaknesses" TEXT NOT NULL DEFAULT '[]',
    "topRisk" TEXT NOT NULL DEFAULT '',
    "roadmap" TEXT NOT NULL DEFAULT '[]',
    "interviewStrategy" TEXT NOT NULL DEFAULT '',
    "roleAdvice" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "meta" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "CareerStrategy_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CareerStrategy_userId_key" ON "CareerStrategy"("userId");
CREATE INDEX "CareerStrategy_goalId_idx" ON "CareerStrategy"("goalId");

-- 回滚：
-- DROP TABLE "CareerStrategy";
