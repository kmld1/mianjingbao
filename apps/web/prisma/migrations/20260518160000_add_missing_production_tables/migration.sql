-- CreateTable
CREATE TABLE IF NOT EXISTS "CompanyInterviewProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "companyName" TEXT NOT NULL,
    "industry" TEXT NOT NULL DEFAULT '',
    "commonRoles" TEXT NOT NULL DEFAULT '[]',
    "interviewStyle" TEXT NOT NULL DEFAULT '',
    "questionTypes" TEXT NOT NULL DEFAULT '[]',
    "followUpPatterns" TEXT NOT NULL DEFAULT '[]',
    "focusPoints" TEXT NOT NULL DEFAULT '[]',
    "typicalFailures" TEXT NOT NULL DEFAULT '[]',
    "cultureKeywords" TEXT NOT NULL DEFAULT '[]',
    "scoringWeights" TEXT NOT NULL DEFAULT '{}',
    "source" TEXT NOT NULL DEFAULT 'ai_generated',
    "sourceNote" TEXT NOT NULL DEFAULT '',
    "credibility" TEXT NOT NULL DEFAULT 'low',
    "status" TEXT NOT NULL DEFAULT 'published',
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "userId" TEXT NOT NULL,
    CONSTRAINT "CompanyInterviewProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "InterviewerConcern" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "concernKey" TEXT NOT NULL,
    "labelZh" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'general',
    "correctionAdvice" TEXT NOT NULL DEFAULT '',
    "trainingPrompt" TEXT NOT NULL DEFAULT '',
    "visible" BOOLEAN NOT NULL DEFAULT true
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "InterviewerConcernReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "concernKey" TEXT NOT NULL,
    "concernLabel" TEXT NOT NULL,
    "concernSource" TEXT NOT NULL,
    "riskySnippet" TEXT NOT NULL DEFAULT '',
    "correctionAdvice" TEXT NOT NULL DEFAULT '',
    "nextTraining" TEXT NOT NULL DEFAULT '',
    "answerTemplate" TEXT NOT NULL DEFAULT '',
    "sourceType" TEXT NOT NULL DEFAULT 'analysis',
    "userId" TEXT NOT NULL,
    "analysisId" TEXT,
    CONSTRAINT "InterviewerConcernReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FailureDebrief" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "company" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT '',
    "round" TEXT NOT NULL DEFAULT '',
    "format" TEXT NOT NULL DEFAULT '',
    "questionAsked" TEXT NOT NULL DEFAULT '',
    "userAnswer" TEXT NOT NULL DEFAULT '',
    "stuckPoint" TEXT NOT NULL DEFAULT '',
    "result" TEXT NOT NULL DEFAULT 'rejected',
    "feeling" TEXT NOT NULL DEFAULT '',
    "topReasons" TEXT NOT NULL DEFAULT '[]',
    "biggestConcern" TEXT NOT NULL DEFAULT '',
    "riskySnippets" TEXT NOT NULL DEFAULT '[]',
    "howToRedo" TEXT NOT NULL DEFAULT '',
    "nextTraining" TEXT NOT NULL DEFAULT '',
    "needStarRewrite" BOOLEAN NOT NULL DEFAULT false,
    "needCompanyTraining" BOOLEAN NOT NULL DEFAULT false,
    "shareCardCopy" TEXT NOT NULL DEFAULT '',
    "userId" TEXT NOT NULL,
    CONSTRAINT "FailureDebrief_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "RoleExpressionPack" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "roleKey" TEXT NOT NULL,
    "labelZh" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "capabilityModel" TEXT NOT NULL DEFAULT '[]',
    "jdKeywords" TEXT NOT NULL DEFAULT '[]',
    "questionTypes" TEXT NOT NULL DEFAULT '[]',
    "focusPoints" TEXT NOT NULL DEFAULT '[]',
    "typicalFailures" TEXT NOT NULL DEFAULT '[]',
    "starTemplate" TEXT NOT NULL DEFAULT '',
    "projectTemplate" TEXT NOT NULL DEFAULT '',
    "trainingPlan" TEXT NOT NULL DEFAULT '[]',
    "visible" BOOLEAN NOT NULL DEFAULT true
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SprintPlan" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "interviewTime" TEXT NOT NULL DEFAULT '',
    "interviewRound" TEXT NOT NULL DEFAULT '',
    "interviewLanguage" TEXT NOT NULL DEFAULT 'zh',
    "resumeSnippet" TEXT NOT NULL DEFAULT '',
    "jdSnippet" TEXT NOT NULL DEFAULT '',
    "biggestWorry" TEXT NOT NULL DEFAULT '',
    "needPressure" BOOLEAN NOT NULL DEFAULT false,
    "needCompanyTraining" BOOLEAN NOT NULL DEFAULT false,
    "sprintSummary" TEXT NOT NULL DEFAULT '',
    "mustPracticeQuestions" TEXT NOT NULL DEFAULT '[]',
    "projectRiskPoints" TEXT NOT NULL DEFAULT '[]',
    "selfIntroduction" TEXT NOT NULL DEFAULT '{}',
    "reverseQuestions" TEXT NOT NULL DEFAULT '[]',
    "preInterviewChecklist" TEXT NOT NULL DEFAULT '[]',
    "pressureFollowUps" TEXT NOT NULL DEFAULT '[]',
    "sprintTrainingTasks" TEXT NOT NULL DEFAULT '[]',
    "estimatedPrepTime" TEXT NOT NULL DEFAULT '',
    "nextBestAction" TEXT NOT NULL DEFAULT '',
    "confidenceNote" TEXT NOT NULL DEFAULT '',
    "companyStyleRef" TEXT NOT NULL DEFAULT '',
    "concernRef" TEXT NOT NULL DEFAULT '',
    "rolePackRef" TEXT NOT NULL DEFAULT '',
    "sourceCredibility" TEXT NOT NULL DEFAULT 'unverified',
    "isPreview" BOOLEAN NOT NULL DEFAULT false,
    "userId" TEXT NOT NULL,
    CONSTRAINT "SprintPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AiUsageTrainingItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "question" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'ai_usage',
    "intent" TEXT NOT NULL DEFAULT '',
    "answerFramework" TEXT NOT NULL DEFAULT '',
    "followUpDirs" TEXT NOT NULL DEFAULT '[]',
    "scoringCriteria" TEXT NOT NULL DEFAULT '[]',
    "visible" BOOLEAN NOT NULL DEFAULT true
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "RoleTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "roleKey" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "titleZh" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "scenarioZh" TEXT NOT NULL,
    "scenarioEn" TEXT NOT NULL,
    "businessGoalZh" TEXT NOT NULL,
    "businessGoalEn" TEXT NOT NULL,
    "knownInfoZh" TEXT NOT NULL,
    "knownInfoEn" TEXT NOT NULL,
    "constraintsZh" TEXT NOT NULL,
    "constraintsEn" TEXT NOT NULL,
    "outputReqZh" TEXT NOT NULL,
    "outputReqEn" TEXT NOT NULL,
    "followUpZh" TEXT NOT NULL DEFAULT '[]',
    "followUpEn" TEXT NOT NULL DEFAULT '[]',
    "scoreDimensions" TEXT NOT NULL DEFAULT '[]',
    "difficulty" TEXT NOT NULL DEFAULT 'medium',
    "source" TEXT NOT NULL DEFAULT 'ai_generated_practice',
    "credibility" TEXT NOT NULL DEFAULT 'unverified',
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'published'
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "RoleTaskResult" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "roleTaskId" TEXT NOT NULL,
    "roleKey" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "userAnswer" TEXT NOT NULL DEFAULT '',
    "followUpAnswers" TEXT NOT NULL DEFAULT '[]',
    "prepMode" TEXT NOT NULL DEFAULT 'standard',
    "scores" TEXT NOT NULL DEFAULT '{}',
    "totalScore" INTEGER NOT NULL DEFAULT 0,
    "biggestConcern" TEXT NOT NULL DEFAULT '',
    "concernSource" TEXT NOT NULL DEFAULT '',
    "riskySnippets" TEXT NOT NULL DEFAULT '[]',
    "correctionAdvice" TEXT NOT NULL DEFAULT '',
    "evidenceCard" TEXT NOT NULL DEFAULT '{}',
    "improvementPlan" TEXT NOT NULL DEFAULT '[]',
    "nextTrainingTasks" TEXT NOT NULL DEFAULT '[]',
    "confidenceNote" TEXT NOT NULL DEFAULT '',
    "isPreview" BOOLEAN NOT NULL DEFAULT false,
    "userId" TEXT NOT NULL,
    CONSTRAINT "RoleTaskResult_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "InterviewOutcome" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "interviewRound" TEXT NOT NULL DEFAULT '',
    "interviewTime" TEXT NOT NULL DEFAULT '',
    "interviewFormat" TEXT NOT NULL DEFAULT '',
    "interviewLanguage" TEXT NOT NULL DEFAULT 'zh',
    "outcome" TEXT NOT NULL DEFAULT 'pending',
    "questionsAsked" TEXT NOT NULL DEFAULT '',
    "answeredWell" TEXT NOT NULL DEFAULT '',
    "stuckPoints" TEXT NOT NULL DEFAULT '',
    "wasProjectFollowUp" BOOLEAN NOT NULL DEFAULT false,
    "wasMotivationFollowUp" BOOLEAN NOT NULL DEFAULT false,
    "wasAiCapabilityFollowUp" BOOLEAN NOT NULL DEFAULT false,
    "officialFeedback" TEXT NOT NULL DEFAULT '',
    "selfRating" INTEGER NOT NULL DEFAULT 0,
    "nextInterviewTime" TEXT NOT NULL DEFAULT '',
    "salary" TEXT NOT NULL DEFAULT '',
    "city" TEXT NOT NULL DEFAULT '',
    "industry" TEXT NOT NULL DEFAULT '',
    "teamInfo" TEXT NOT NULL DEFAULT '',
    "growthPotential" TEXT NOT NULL DEFAULT '',
    "stability" TEXT NOT NULL DEFAULT '',
    "workIntensity" TEXT NOT NULL DEFAULT '',
    "personalPreference" TEXT NOT NULL DEFAULT '',
    "outcomeSummary" TEXT NOT NULL DEFAULT '',
    "likelySuccessFactors" TEXT NOT NULL DEFAULT '[]',
    "likelyRejectionReasons" TEXT NOT NULL DEFAULT '[]',
    "interviewerConcerns" TEXT NOT NULL DEFAULT '[]',
    "riskyAnswerSnippets" TEXT NOT NULL DEFAULT '[]',
    "nextRoundPreparation" TEXT NOT NULL DEFAULT '[]',
    "offerDecisionChecklist" TEXT NOT NULL DEFAULT '[]',
    "salaryNegotiationPrep" TEXT NOT NULL DEFAULT '',
    "nextTrainingPlan" TEXT NOT NULL DEFAULT '[]',
    "growthUpdate" TEXT NOT NULL DEFAULT '{}',
    "confidenceNote" TEXT NOT NULL DEFAULT '',
    "isPreview" BOOLEAN NOT NULL DEFAULT false,
    "userId" TEXT NOT NULL,
    CONSTRAINT "InterviewOutcome_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CompanyInterviewProfile_companyName_idx" ON "CompanyInterviewProfile"("companyName");
CREATE INDEX IF NOT EXISTS "CompanyInterviewProfile_industry_idx" ON "CompanyInterviewProfile"("industry");
CREATE INDEX IF NOT EXISTS "CompanyInterviewProfile_credibility_idx" ON "CompanyInterviewProfile"("credibility");
CREATE INDEX IF NOT EXISTS "CompanyInterviewProfile_status_idx" ON "CompanyInterviewProfile"("status");
CREATE INDEX IF NOT EXISTS "CompanyInterviewProfile_userId_idx" ON "CompanyInterviewProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "InterviewerConcern_concernKey_key" ON "InterviewerConcern"("concernKey");
CREATE INDEX IF NOT EXISTS "InterviewerConcern_category_idx" ON "InterviewerConcern"("category");
CREATE INDEX IF NOT EXISTS "InterviewerConcern_visible_idx" ON "InterviewerConcern"("visible");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "InterviewerConcernReport_userId_idx" ON "InterviewerConcernReport"("userId");
CREATE INDEX IF NOT EXISTS "InterviewerConcernReport_concernKey_idx" ON "InterviewerConcernReport"("concernKey");
CREATE INDEX IF NOT EXISTS "InterviewerConcernReport_createdAt_idx" ON "InterviewerConcernReport"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FailureDebrief_userId_idx" ON "FailureDebrief"("userId");
CREATE INDEX IF NOT EXISTS "FailureDebrief_company_idx" ON "FailureDebrief"("company");
CREATE INDEX IF NOT EXISTS "FailureDebrief_createdAt_idx" ON "FailureDebrief"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "RoleExpressionPack_roleKey_key" ON "RoleExpressionPack"("roleKey");
CREATE INDEX IF NOT EXISTS "RoleExpressionPack_visible_idx" ON "RoleExpressionPack"("visible");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SprintPlan_company_idx" ON "SprintPlan"("company");
CREATE INDEX IF NOT EXISTS "SprintPlan_role_idx" ON "SprintPlan"("role");
CREATE INDEX IF NOT EXISTS "SprintPlan_userId_idx" ON "SprintPlan"("userId");
CREATE INDEX IF NOT EXISTS "SprintPlan_createdAt_idx" ON "SprintPlan"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AiUsageTrainingItem_category_idx" ON "AiUsageTrainingItem"("category");
CREATE INDEX IF NOT EXISTS "AiUsageTrainingItem_visible_idx" ON "AiUsageTrainingItem"("visible");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RoleTask_roleKey_idx" ON "RoleTask"("roleKey");
CREATE INDEX IF NOT EXISTS "RoleTask_taskType_idx" ON "RoleTask"("taskType");
CREATE INDEX IF NOT EXISTS "RoleTask_difficulty_idx" ON "RoleTask"("difficulty");
CREATE INDEX IF NOT EXISTS "RoleTask_visible_idx" ON "RoleTask"("visible");
CREATE INDEX IF NOT EXISTS "RoleTask_status_idx" ON "RoleTask"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RoleTaskResult_roleTaskId_idx" ON "RoleTaskResult"("roleTaskId");
CREATE INDEX IF NOT EXISTS "RoleTaskResult_roleKey_idx" ON "RoleTaskResult"("roleKey");
CREATE INDEX IF NOT EXISTS "RoleTaskResult_userId_idx" ON "RoleTaskResult"("userId");
CREATE INDEX IF NOT EXISTS "RoleTaskResult_createdAt_idx" ON "RoleTaskResult"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "InterviewOutcome_company_idx" ON "InterviewOutcome"("company");
CREATE INDEX IF NOT EXISTS "InterviewOutcome_role_idx" ON "InterviewOutcome"("role");
CREATE INDEX IF NOT EXISTS "InterviewOutcome_outcome_idx" ON "InterviewOutcome"("outcome");
CREATE INDEX IF NOT EXISTS "InterviewOutcome_userId_idx" ON "InterviewOutcome"("userId");
CREATE INDEX IF NOT EXISTS "InterviewOutcome_createdAt_idx" ON "InterviewOutcome"("createdAt");
