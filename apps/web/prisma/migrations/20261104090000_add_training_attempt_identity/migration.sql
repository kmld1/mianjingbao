ALTER TABLE "EvidenceChain" ADD COLUMN "questionFingerprint" TEXT;
ALTER TABLE "EvidenceChain" ADD COLUMN "attemptFingerprint" TEXT;
ALTER TABLE "EvidenceChain" ADD COLUMN "attemptKind" TEXT;

CREATE UNIQUE INDEX "EvidenceChain_userId_taskId_attemptFingerprint_key"
ON "EvidenceChain"("userId", "taskId", "attemptFingerprint");
