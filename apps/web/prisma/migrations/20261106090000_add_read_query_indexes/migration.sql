-- 针对实测出现 TEMP B-TREE 排序的读取路径增加复合索引。
CREATE INDEX "HistoryRecord_userId_createdAt_idx" ON "HistoryRecord"("userId", "createdAt");
CREATE INDEX "Analysis_userId_createdAt_idx" ON "Analysis"("userId", "createdAt");
CREATE INDEX "TrainingPlan_userId_status_createdAt_idx" ON "TrainingPlan"("userId", "status", "createdAt");
CREATE INDEX "TrainingPlan_userId_status_completedAt_idx" ON "TrainingPlan"("userId", "status", "completedAt");
CREATE INDEX "EvidenceChain_userId_memoryStatus_createdAt_idx" ON "EvidenceChain"("userId", "memoryStatus", "createdAt");
