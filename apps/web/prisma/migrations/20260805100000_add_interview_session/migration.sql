-- AI 模拟面试 2.0：面试会话与逐轮记录（纯新增，不影响旧数据）

-- 创建 InterviewSession 表：一次模拟面试会话（技术/HR/压力模式）
CREATE TABLE "InterviewSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL DEFAULT '',
    "targetRole" TEXT NOT NULL DEFAULT '',
    "jdSummary" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL DEFAULT 'technical',
    "status" TEXT NOT NULL DEFAULT 'active',
    "currentRound" INTEGER NOT NULL DEFAULT 0,
    "totalRounds" INTEGER NOT NULL DEFAULT 6,
    "overallScore" INTEGER,
    "historyRecordId" TEXT NOT NULL DEFAULT '',
    "pressureMode" TEXT NOT NULL DEFAULT 'standard',
    "interviewType" TEXT NOT NULL DEFAULT 'technical',
    "companyStyle" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "InterviewSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "InterviewSession_userId_idx" ON "InterviewSession"("userId");
CREATE INDEX "InterviewSession_status_idx" ON "InterviewSession"("status");
CREATE INDEX "InterviewSession_createdAt_idx" ON "InterviewSession"("createdAt");

-- 创建 InterviewRound 表：每轮 问题/回答/AI追问/评分/改进建议
CREATE TABLE "InterviewRound" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sessionId" TEXT NOT NULL,
    "roundIndex" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL DEFAULT '',
    "followUpQuestion" TEXT NOT NULL DEFAULT '',
    "followUpType" TEXT NOT NULL DEFAULT 'none',
    "followUpReason" TEXT NOT NULL DEFAULT '',
    "score" INTEGER NOT NULL DEFAULT 0,
    "feedback" TEXT NOT NULL DEFAULT '',
    "improvementTip" TEXT NOT NULL DEFAULT '',
    "dimensions" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "InterviewRound_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "InterviewSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "InterviewRound_sessionId_roundIndex_key" ON "InterviewRound"("sessionId", "roundIndex");
CREATE INDEX "InterviewRound_sessionId_idx" ON "InterviewRound"("sessionId");
CREATE INDEX "InterviewRound_createdAt_idx" ON "InterviewRound"("createdAt");

-- 回滚：
-- DROP TABLE "InterviewRound";
-- DROP TABLE "InterviewSession";
