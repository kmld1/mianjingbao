-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email" TEXT,
    "name" TEXT,
    "avatar" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'zh-CN',
    "theme" TEXT NOT NULL DEFAULT 'dark',
    "themeColor" TEXT NOT NULL DEFAULT 'indigo',
    "membershipTier" TEXT NOT NULL DEFAULT 'free',
    "membershipExpiresAt" DATETIME,
    "meta" TEXT NOT NULL DEFAULT '{}'
);

-- CreateTable
CREATE TABLE "Resume" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "userId" TEXT NOT NULL,
    CONSTRAINT "Resume_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JobDescription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "company" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "location" TEXT,
    "category" TEXT NOT NULL DEFAULT 'general',
    "content" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    CONSTRAINT "JobDescription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Analysis" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "overallScore" INTEGER NOT NULL,
    "logic" INTEGER NOT NULL DEFAULT 50,
    "expression" INTEGER NOT NULL DEFAULT 50,
    "professionalism" INTEGER NOT NULL DEFAULT 50,
    "structure" INTEGER NOT NULL DEFAULT 50,
    "depth" INTEGER NOT NULL DEFAULT 50,
    "summary" TEXT NOT NULL,
    "transcript" TEXT NOT NULL,
    "nextBestAction" TEXT NOT NULL DEFAULT '',
    "strengths" TEXT NOT NULL,
    "weaknesses" TEXT NOT NULL,
    "suggestions" TEXT NOT NULL,
    "perQuestion" TEXT NOT NULL,
    "drillPlan" TEXT NOT NULL DEFAULT '[]',
    "mockInterviewTopics" TEXT NOT NULL DEFAULT '[]',
    "roleFitScore" INTEGER NOT NULL DEFAULT 0,
    "bestFitRoles" TEXT NOT NULL DEFAULT '[]',
    "gapAnalysis" TEXT NOT NULL DEFAULT '',
    "actionPlan" TEXT NOT NULL DEFAULT '{}',
    "resumeHighlights" TEXT NOT NULL DEFAULT '[]',
    "resumeWeaknesses" TEXT NOT NULL DEFAULT '[]',
    "jdMatchScore" INTEGER NOT NULL DEFAULT 0,
    "jdFitPoints" TEXT NOT NULL DEFAULT '[]',
    "riskPoints" TEXT NOT NULL DEFAULT '[]',
    "oneLineRoast" TEXT NOT NULL DEFAULT '',
    "interviewPersonality" TEXT NOT NULL DEFAULT '',
    "personalityType" TEXT NOT NULL DEFAULT '',
    "trendForecast" TEXT NOT NULL DEFAULT '{}',
    "topLossReasons" TEXT NOT NULL DEFAULT '[]',
    "shareCardCopy" TEXT NOT NULL DEFAULT '',
    "interviewerCritique" TEXT NOT NULL DEFAULT '{}',
    "userId" TEXT NOT NULL,
    "resumeId" TEXT,
    "jdId" TEXT,
    CONSTRAINT "Analysis_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Analysis_resumeId_fkey" FOREIGN KEY ("resumeId") REFERENCES "Resume" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Analysis_jdId_fkey" FOREIGN KEY ("jdId") REFERENCES "JobDescription" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InterviewQuestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "category" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "answerFramework" TEXT NOT NULL,
    "followUpDirs" TEXT NOT NULL DEFAULT '[]',
    "hints" TEXT NOT NULL DEFAULT '[]',
    "scoringCriteria" TEXT NOT NULL DEFAULT '[]',
    "userId" TEXT NOT NULL,
    "jdId" TEXT,
    CONSTRAINT "InterviewQuestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InterviewQuestion_jdId_fkey" FOREIGN KEY ("jdId") REFERENCES "JobDescription" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HistoryRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "detail" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "analysisId" TEXT,
    CONSTRAINT "HistoryRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HistoryRecord_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "Analysis" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UserAchievement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "unlockedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "achievementId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    CONSTRAINT "UserAchievement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UsageRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ip" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "EventLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event" TEXT NOT NULL,
    "meta" TEXT NOT NULL DEFAULT '{}',
    "userId" TEXT NOT NULL,
    CONSTRAINT "EventLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FeedbackRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "understood" BOOLEAN NOT NULL,
    "useful" BOOLEAN NOT NULL,
    "continueUse" BOOLEAN NOT NULL,
    "bestFeature" TEXT NOT NULL DEFAULT '',
    "worstFeature" TEXT NOT NULL DEFAULT '',
    "comment" TEXT NOT NULL DEFAULT '',
    "userId" TEXT NOT NULL,
    CONSTRAINT "FeedbackRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PricingEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "plan" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    CONSTRAINT "PricingEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PersonalityProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "personalityType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "strengths" TEXT NOT NULL DEFAULT '[]',
    "weaknesses" TEXT NOT NULL DEFAULT '[]',
    "bestFitRoles" TEXT NOT NULL DEFAULT '[]',
    "trainingAdvice" TEXT NOT NULL DEFAULT '[]',
    "interviewTips" TEXT NOT NULL DEFAULT '[]',
    "passProbability" INTEGER NOT NULL DEFAULT 50,
    "userId" TEXT NOT NULL,
    CONSTRAINT "PersonalityProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TrainingPlan" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "targetWeakness" TEXT NOT NULL,
    "tasks" TEXT NOT NULL DEFAULT '[]',
    "preScore" INTEGER NOT NULL DEFAULT 0,
    "postScore" INTEGER NOT NULL DEFAULT 0,
    "analysisId" TEXT,
    "userId" TEXT NOT NULL,
    CONSTRAINT "TrainingPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ScoreTrend" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "overallScore" INTEGER NOT NULL,
    "logic" INTEGER NOT NULL DEFAULT 50,
    "expression" INTEGER NOT NULL DEFAULT 50,
    "professionalism" INTEGER NOT NULL DEFAULT 50,
    "structure" INTEGER NOT NULL DEFAULT 50,
    "depth" INTEGER NOT NULL DEFAULT 50,
    "period" TEXT NOT NULL DEFAULT '30d',
    "analysisId" TEXT,
    "userId" TEXT NOT NULL,
    CONSTRAINT "ScoreTrend_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "Analysis" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ScoreTrend_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PaymentLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderId" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'CNY',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "method" TEXT NOT NULL DEFAULT '',
    "tier" TEXT NOT NULL DEFAULT 'free',
    "meta" TEXT NOT NULL DEFAULT '{}',
    "userId" TEXT NOT NULL,
    CONSTRAINT "PaymentLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AppConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL DEFAULT '{}',
    "category" TEXT NOT NULL DEFAULT 'general',
    "updatedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AiCallLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "taskType" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "modelTier" TEXT NOT NULL DEFAULT 'flash',
    "isFallback" BOOLEAN NOT NULL DEFAULT false,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "estimatedCostCNY" REAL NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "routeReason" TEXT NOT NULL DEFAULT ''
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_email_idx" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_membershipTier_idx" ON "User"("membershipTier");

-- CreateIndex
CREATE INDEX "Resume_userId_idx" ON "Resume"("userId");

-- CreateIndex
CREATE INDEX "Resume_createdAt_idx" ON "Resume"("createdAt");

-- CreateIndex
CREATE INDEX "JobDescription_userId_idx" ON "JobDescription"("userId");

-- CreateIndex
CREATE INDEX "JobDescription_category_idx" ON "JobDescription"("category");

-- CreateIndex
CREATE INDEX "JobDescription_createdAt_idx" ON "JobDescription"("createdAt");

-- CreateIndex
CREATE INDEX "Analysis_userId_idx" ON "Analysis"("userId");

-- CreateIndex
CREATE INDEX "Analysis_createdAt_idx" ON "Analysis"("createdAt");

-- CreateIndex
CREATE INDEX "Analysis_overallScore_idx" ON "Analysis"("overallScore");

-- CreateIndex
CREATE INDEX "InterviewQuestion_userId_idx" ON "InterviewQuestion"("userId");

-- CreateIndex
CREATE INDEX "InterviewQuestion_category_idx" ON "InterviewQuestion"("category");

-- CreateIndex
CREATE INDEX "InterviewQuestion_createdAt_idx" ON "InterviewQuestion"("createdAt");

-- CreateIndex
CREATE INDEX "HistoryRecord_userId_idx" ON "HistoryRecord"("userId");

-- CreateIndex
CREATE INDEX "HistoryRecord_type_idx" ON "HistoryRecord"("type");

-- CreateIndex
CREATE INDEX "HistoryRecord_createdAt_idx" ON "HistoryRecord"("createdAt");

-- CreateIndex
CREATE INDEX "UserAchievement_userId_idx" ON "UserAchievement"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserAchievement_achievementId_userId_key" ON "UserAchievement"("achievementId", "userId");

-- CreateIndex
CREATE INDEX "UsageRecord_ip_createdAt_idx" ON "UsageRecord"("ip", "createdAt");

-- CreateIndex
CREATE INDEX "EventLog_userId_idx" ON "EventLog"("userId");

-- CreateIndex
CREATE INDEX "EventLog_event_idx" ON "EventLog"("event");

-- CreateIndex
CREATE INDEX "EventLog_createdAt_idx" ON "EventLog"("createdAt");

-- CreateIndex
CREATE INDEX "FeedbackRecord_userId_idx" ON "FeedbackRecord"("userId");

-- CreateIndex
CREATE INDEX "FeedbackRecord_createdAt_idx" ON "FeedbackRecord"("createdAt");

-- CreateIndex
CREATE INDEX "PricingEvent_userId_idx" ON "PricingEvent"("userId");

-- CreateIndex
CREATE INDEX "PricingEvent_plan_idx" ON "PricingEvent"("plan");

-- CreateIndex
CREATE INDEX "PricingEvent_createdAt_idx" ON "PricingEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PersonalityProfile_userId_key" ON "PersonalityProfile"("userId");

-- CreateIndex
CREATE INDEX "TrainingPlan_userId_idx" ON "TrainingPlan"("userId");

-- CreateIndex
CREATE INDEX "TrainingPlan_status_idx" ON "TrainingPlan"("status");

-- CreateIndex
CREATE INDEX "TrainingPlan_createdAt_idx" ON "TrainingPlan"("createdAt");

-- CreateIndex
CREATE INDEX "ScoreTrend_userId_idx" ON "ScoreTrend"("userId");

-- CreateIndex
CREATE INDEX "ScoreTrend_period_idx" ON "ScoreTrend"("period");

-- CreateIndex
CREATE INDEX "ScoreTrend_createdAt_idx" ON "ScoreTrend"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentLog_orderId_key" ON "PaymentLog"("orderId");

-- CreateIndex
CREATE INDEX "PaymentLog_userId_idx" ON "PaymentLog"("userId");

-- CreateIndex
CREATE INDEX "PaymentLog_status_idx" ON "PaymentLog"("status");

-- CreateIndex
CREATE INDEX "PaymentLog_createdAt_idx" ON "PaymentLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AppConfig_key_key" ON "AppConfig"("key");

-- CreateIndex
CREATE INDEX "AppConfig_category_idx" ON "AppConfig"("category");

-- CreateIndex
CREATE INDEX "AiCallLog_taskType_idx" ON "AiCallLog"("taskType");

-- CreateIndex
CREATE INDEX "AiCallLog_providerId_idx" ON "AiCallLog"("providerId");

-- CreateIndex
CREATE INDEX "AiCallLog_modelTier_idx" ON "AiCallLog"("modelTier");

-- CreateIndex
CREATE INDEX "AiCallLog_createdAt_idx" ON "AiCallLog"("createdAt");
