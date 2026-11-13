ALTER TABLE "AiCallLog" ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AiCallLog" ADD COLUMN "requestId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AiCallLog" ADD COLUMN "endpoint" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AiCallLog" ADD COLUMN "errorCode" TEXT NOT NULL DEFAULT '';

CREATE INDEX "AiCallLog_userId_idx" ON "AiCallLog"("userId");
CREATE INDEX "AiCallLog_endpoint_idx" ON "AiCallLog"("endpoint");
