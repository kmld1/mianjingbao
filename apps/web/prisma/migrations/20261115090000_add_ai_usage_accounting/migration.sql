-- Preserve historical values without claiming that legacy totals are complete.
CREATE TABLE "new_AiCallLog" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "userId" TEXT NOT NULL DEFAULT '',
  "requestId" TEXT NOT NULL DEFAULT '',
  "endpoint" TEXT NOT NULL DEFAULT '',
  "taskType" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "modelTier" TEXT NOT NULL DEFAULT 'flash',
  "isFallback" BOOLEAN NOT NULL DEFAULT false,
  "promptTokens" INTEGER,
  "completionTokens" INTEGER,
  "totalTokens" INTEGER,
  "estimatedCostCNY" REAL,
  "usageStatus" TEXT NOT NULL DEFAULT 'legacy_unknown',
  "costStatus" TEXT NOT NULL DEFAULT 'unknown',
  "requestCount" INTEGER,
  "latencyMs" INTEGER NOT NULL DEFAULT 0,
  "success" BOOLEAN NOT NULL DEFAULT true,
  "errorCode" TEXT NOT NULL DEFAULT '',
  "routeReason" TEXT NOT NULL DEFAULT ''
);

INSERT INTO "new_AiCallLog" (
  "id", "createdAt", "userId", "requestId", "endpoint", "taskType", "providerId",
  "model", "modelTier", "isFallback", "promptTokens", "completionTokens", "totalTokens",
  "estimatedCostCNY", "latencyMs", "success", "errorCode", "routeReason"
)
SELECT
  "id", "createdAt", "userId", "requestId", "endpoint", "taskType", "providerId",
  "model", "modelTier", "isFallback", "promptTokens", "completionTokens", "totalTokens",
  "estimatedCostCNY", "latencyMs", "success", "errorCode", "routeReason"
FROM "AiCallLog";

DROP TABLE "AiCallLog";
ALTER TABLE "new_AiCallLog" RENAME TO "AiCallLog";

CREATE INDEX "AiCallLog_taskType_idx" ON "AiCallLog"("taskType");
CREATE INDEX "AiCallLog_providerId_idx" ON "AiCallLog"("providerId");
CREATE INDEX "AiCallLog_modelTier_idx" ON "AiCallLog"("modelTier");
CREATE INDEX "AiCallLog_createdAt_idx" ON "AiCallLog"("createdAt");
CREATE INDEX "AiCallLog_userId_idx" ON "AiCallLog"("userId");
CREATE INDEX "AiCallLog_endpoint_idx" ON "AiCallLog"("endpoint");
