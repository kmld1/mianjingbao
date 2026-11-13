-- 报告正文从 AppConfig 迁到独立表：新写入不再扩大配置表，旧行保留作为回滚副本。
CREATE TABLE "ReportDocument" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "markdown" TEXT NOT NULL,
    "revision" TEXT NOT NULL DEFAULT '',
    "generatedRevision" TEXT NOT NULL DEFAULT '',
    "sourceRoute" TEXT NOT NULL DEFAULT '',
    "relatedLinksJson" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'active',
    "titleCustomized" BOOLEAN NOT NULL DEFAULT false,
    "userEditedAt" DATETIME,
    "deletedAt" DATETIME,
    CONSTRAINT "ReportDocument_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ReportDocument_userId_kind_sourceId_key" ON "ReportDocument"("userId", "kind", "sourceId");
CREATE INDEX "ReportDocument_userId_status_createdAt_idx" ON "ReportDocument"("userId", "status", "createdAt");
CREATE INDEX "ReportDocument_userId_createdAt_idx" ON "ReportDocument"("userId", "createdAt");
CREATE INDEX "ReportDocument_status_idx" ON "ReportDocument"("status");

INSERT OR IGNORE INTO "ReportDocument" (
    "id", "createdAt", "updatedAt", "userId", "kind", "sourceId", "title", "fileName",
    "markdown", "revision", "generatedRevision", "sourceRoute", "relatedLinksJson",
    "status", "titleCustomized", "userEditedAt", "deletedAt"
)
SELECT
    json_extract("value", '$.id'),
    COALESCE(strftime('%Y-%m-%dT%H:%M:%f+00:00', json_extract("value", '$.createdAt')), CURRENT_TIMESTAMP),
    COALESCE(strftime('%Y-%m-%dT%H:%M:%f+00:00', json_extract("value", '$.createdAt')), CURRENT_TIMESTAMP),
    json_extract("value", '$.userId'),
    json_extract("value", '$.kind'),
    json_extract("value", '$.sourceId'),
    json_extract("value", '$.title'),
    json_extract("value", '$.fileName'),
    json_extract("value", '$.markdown'),
    COALESCE(json_extract("value", '$.generatedRevision'), ''),
    COALESCE(json_extract("value", '$.generatedRevision'), ''),
    '',
    '[]',
    'active',
    0,
    NULL,
    NULL
FROM "AppConfig"
WHERE "category" = 'reports'
  AND "key" LIKE 'reports.document.%'
  AND json_valid("value")
  AND json_extract("value", '$.userId') IS NOT NULL
  AND json_extract("value", '$.kind') IN ('interview', 'training', 'history')
  AND json_extract("value", '$.markdown') IS NOT NULL
  AND EXISTS (SELECT 1 FROM "User" WHERE "User"."id" = json_extract("AppConfig"."value", '$.userId'));