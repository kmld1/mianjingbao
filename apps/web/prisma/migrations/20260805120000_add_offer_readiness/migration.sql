-- SaaS 3.0 Phase 2：岗位竞争力评分（纯新增，不影响旧数据）

-- 创建 OfferReadiness 表：每用户一条岗位竞争力快照（重算即覆盖）
CREATE TABLE "OfferReadiness" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "goalId" TEXT NOT NULL DEFAULT '',
    "totalScore" INTEGER NOT NULL DEFAULT 0,
    "techMatch" INTEGER NOT NULL DEFAULT 50,
    "experienceMatch" INTEGER NOT NULL DEFAULT 50,
    "expressionScore" INTEGER NOT NULL DEFAULT 50,
    "projectDepth" INTEGER NOT NULL DEFAULT 50,
    "roleMatch" INTEGER NOT NULL DEFAULT 50,
    "probability" INTEGER NOT NULL DEFAULT 50,
    "level" TEXT NOT NULL DEFAULT 'developing',
    "gaps" TEXT NOT NULL DEFAULT '[]',
    "improvementPath" TEXT NOT NULL DEFAULT '[]',
    "meta" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "OfferReadiness_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "OfferReadiness_userId_key" ON "OfferReadiness"("userId");

-- 回滚：
-- DROP TABLE "OfferReadiness";
