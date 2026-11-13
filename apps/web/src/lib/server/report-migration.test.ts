import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { describe, expect, test } from "vitest";

const migration = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../prisma/migrations/20261105120000_add_report_documents/migration.sql",
);

describe("report document migration", () => {
  test("copies legacy AppConfig report bodies into the dedicated table and keeps the old copy", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-report-migration-"));
    const file = path.join(directory, "legacy.db");
    const id = "training-cccccccccccccccccccccccccccccccc";
    const client = createClient({ url: `file:${file}` });
    try {
      await client.executeMultiple(`
        CREATE TABLE "User" ("id" TEXT NOT NULL PRIMARY KEY);
        CREATE TABLE "AppConfig" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "key" TEXT NOT NULL,
          "value" TEXT NOT NULL DEFAULT '{}',
          "category" TEXT NOT NULL DEFAULT 'general',
          "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO "User" ("id") VALUES ('local_owner');
        INSERT INTO "AppConfig" ("id", "key", "value", "category")
        VALUES ('legacy-report', 'reports.document.${id}', '${JSON.stringify({
          id, userId: "local_owner", kind: "training", sourceId: "attempt-1", title: "旧报告",
          fileName: `${id}.md`, markdown: "# 旧报告\n\n已保存的事实。", createdAt: "2026-11-05T08:00:00.000Z",
          generatedRevision: "abc",
        }).replace(/'/g, "''")}', 'reports');
      `);
      const sql = fs.readFileSync(migration, "utf8");
      await client.executeMultiple(sql);
      const rows = await client.execute({ sql: "SELECT * FROM ReportDocument WHERE id = ?", args: [id] });
      expect(rows.rows).toHaveLength(1);
      expect(String(rows.rows[0].userId)).toBe("local_owner");
      expect(String(rows.rows[0].kind)).toBe("training");
      expect(String(rows.rows[0].markdown)).toContain("已保存的事实");
      expect(String(rows.rows[0].generatedRevision)).toBe("abc");
      expect(String(rows.rows[0].status)).toBe("active");
      const legacy = await client.execute("SELECT COUNT(*) AS count FROM AppConfig WHERE category = 'reports'");
      expect(Number(legacy.rows[0].count)).toBe(1);
    } finally {
      await client.close();
    }
  });
});