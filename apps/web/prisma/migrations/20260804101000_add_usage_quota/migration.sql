-- 计次聚合表：替代 EventLog 实时计数（过渡期双写，读优先 UsageQuota、失败回退 EventLog）。
-- 旧用户可从 EventLog 快照回填（scripts 或对账函数），不回填也能通过 fallback 正常工作。
-- 回滚：DROP TABLE "UsageQuota";

-- CreateTable
CREATE TABLE "UsageQuota" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "loopsUsed" INTEGER NOT NULL DEFAULT 0,
    "advancedUsed" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "UsageQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "UsageQuota_userId_periodKey_key" ON "UsageQuota"("userId", "periodKey");

-- CreateIndex
CREATE INDEX "UsageQuota_userId_idx" ON "UsageQuota"("userId");
