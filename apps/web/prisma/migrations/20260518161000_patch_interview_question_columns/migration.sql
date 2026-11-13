ALTER TABLE "InterviewQuestion" ADD COLUMN "visible" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "InterviewQuestion" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'published';
