-- 证据链：结构化沉淀训练评分证据（替代 feedback 文本协议；旧数据兼容，读路径保留文本回退）。
-- 历史数据由 scripts/backfill-evidence-chain 只读幂等回填。
-- 回滚：DROP TABLE "EvidenceChain";

-- CreateTable
CREATE TABLE "EvidenceChain" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL DEFAULT '',
    "taskId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL DEFAULT '',
    "score" INTEGER NOT NULL,
    "evidence" TEXT NOT NULL DEFAULT '',
    "feedback" TEXT NOT NULL DEFAULT '',
    "improvement" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "EvidenceChain_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "EvidenceChain_userId_idx" ON "EvidenceChain"("userId");

-- CreateIndex
CREATE INDEX "EvidenceChain_caseId_idx" ON "EvidenceChain"("caseId");

-- CreateIndex
CREATE INDEX "EvidenceChain_taskId_idx" ON "EvidenceChain"("taskId");

-- CreateIndex
CREATE INDEX "EvidenceChain_dimension_idx" ON "EvidenceChain"("dimension");

-- CreateIndex
CREATE INDEX "EvidenceChain_createdAt_idx" ON "EvidenceChain"("createdAt");
