import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

let prisma: PrismaClient;
let reports: typeof import("./report-service");

const USER = "report_list_owner";
const BASE = new Date("2026-01-01T00:00:00.000Z");

function reportId(index: number) {
  return `history-${index.toString(16).padStart(32, "0")}`;
}

beforeAll(async () => {
  const url = createTempDbUrl("report-list");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("MIANJINGBAO_DATA_DIR", await fs.mkdtemp(path.join(os.tmpdir(), "mjb-list-reports-")));
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  reports = await import("./report-service");
  await prisma.user.create({ data: { id: USER } });
  for (let index = 0; index < 5; index += 1) {
    const createdAt = new Date(BASE.getTime() + (index < 2 ? 0 : index * 1_000));
    await prisma.reportDocument.create({
      data: {
        id: reportId(index), userId: USER, kind: "history", sourceId: `history_${index}`,
        title: `复盘 ${index}`, fileName: `${reportId(index)}.md`, markdown: `# 正文 ${index}`,
        createdAt, status: "active",
      },
    });
  }
  await prisma.reportDocument.create({
    data: {
      id: reportId(9), userId: USER, kind: "history", sourceId: "history_deleted",
      title: "已删除复盘", fileName: `${reportId(9)}.md`, markdown: "",
      createdAt: BASE, status: "deleted",
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("report list pagination", () => {
  test("uses a stable createdAt+id cursor without selecting markdown", async () => {
    const first = await reports.listReportPage(USER, { limit: 2 });
    expect(first.reports).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    expect(first.total).toBe(5);
    expect(first.deleted.map((item) => item.id)).toEqual([reportId(9)]);
    expect(first.reports[0]).not.toHaveProperty("markdown");

    const second = await reports.listReportPage(USER, { limit: 2, cursor: first.nextCursor ?? undefined });
    expect(second.reports).toHaveLength(2);
    const firstIds = new Set(first.reports.map((item) => item.id));
    expect(second.reports.every((item) => !firstIds.has(item.id))).toBe(true);
  });

  test("returns every row exactly once across the full cursor walk", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const result = await reports.listReportPage(USER, { limit: 2, cursor });
      seen.push(...result.reports.map((item) => item.id));
      cursor = result.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  test("filters the complete library before taking a page", async () => {
    const userId = "report_filter_owner";
    await prisma.user.create({ data: { id: userId } });
    await prisma.reportDocument.createMany({ data: Array.from({ length: 105 }, (_, index) => ({
      id: `training-${(1000 + index).toString(16).padStart(32, "0")}`, userId,
      kind: index === 0 ? "interview" : "training", sourceId: `filtered_${index}`,
      title: index === 0 ? "Older searchable review" : `Newer review ${index}`,
      fileName: `filter-${index}.md`, markdown: "# Saved", createdAt: new Date(BASE.getTime() + index * 1000),
    })) });
    const result = await reports.listReportPage(userId, { limit: 100, kind: "interview", search: "searchable" });
    expect(result.reports.map((item) => item.title)).toEqual(["Older searchable review"]);
    expect(result.total).toBe(1);
    expect(result.nextCursor).toBeNull();
  });

  test("paginates deleted reports beyond the first hundred", async () => {
    const userId = "report_deleted_owner";
    await prisma.user.create({ data: { id: userId } });
    await prisma.reportDocument.createMany({ data: Array.from({ length: 101 }, (_, index) => ({
      id: `history-${(2000 + index).toString(16).padStart(32, "0")}`, userId, kind: "history",
      sourceId: `deleted_${index}`, title: `Deleted ${index}`, fileName: `deleted-${index}.md`,
      markdown: "", status: "deleted", createdAt: BASE,
    })) });
    const first = await reports.listReportPage(userId);
    expect(first.deleted).toHaveLength(100);
    expect(first.nextDeletedCursor).toBeTruthy();
    const second = await reports.listReportPage(userId, { deletedCursor: first.nextDeletedCursor!, deletedOnly: true });
    expect(second.reports).toEqual([]);
    expect(second.deleted.map((item) => item.sourceId)).toEqual(["deleted_0"]);
    expect(second.nextDeletedCursor).toBeNull();
  });

  test("repairs missing legacy sources in resumable bounded batches while preserving edits and tombstones", async () => {
    const userId = "report_upgrade_owner";
    await prisma.user.create({ data: { id: userId } });
    for (const id of ["a_history", "b_history", "c_history", "d_history", "e_history"]) {
      await prisma.historyRecord.create({ data: { id, userId, type: "mock_interview", title: id, summary: "Saved legacy assessment", detail: "{}" } });
    }
    const edited = await reports.ensureHistoryReport(userId, "a_history");
    await reports.saveReport(userId, edited!.id, "# Personal note\n\nKeep this.", edited!.revision);
    const deleted = await reports.ensureHistoryReport(userId, "b_history");
    await reports.deleteReport(userId, deleted!.id, deleted!.revision);
    await prisma.interviewSession.create({ data: { id: "legacy_session", userId, status: "completed", historyRecordId: "e_history", targetRole: "Legacy role" } });
    await prisma.trainingPlan.create({ data: { id: "legacy_task", userId, title: "Legacy training", type: "practice", status: "completed", targetWeakness: "Structure", feedback: "Stored feedback" } });
    await prisma.trainingPlan.create({ data: { id: "attempt_task", userId, title: "Two saved attempts", type: "practice", status: "completed", targetWeakness: "Structure" } });
    for (const id of ["attempt_one", "attempt_two", "attempt_deleted"]) {
      await prisma.evidenceChain.create({ data: { id, userId, taskId: "attempt_task", score: 70, answerExcerpt: id, memoryStatus: id === "attempt_deleted" ? "deleted" : "active" } });
    }
    expect((await reports.listReportPage(userId)).total).toBe(1);
    const aiCalls = await prisma.aiCallLog.count({ where: { userId } });
    const first = await reports.backfillMissingReports(userId, { limit: 2, restart: true });
    expect(first.processed).toBe(2);
    expect(first.more).toBe(true);
    // Reload the service as after a restart: progress belongs to the temporary database.
    vi.resetModules();
    reports = await import("./report-service");
    let pending = first.more;
    for (let batch = 0; pending && batch < 8; batch += 1) {
      const result = await reports.backfillMissingReports(userId, { limit: 2 });
      expect(result.processed).toBeLessThanOrEqual(2);
      pending = result.more;
    }
    expect(pending).toBe(false);
    const list = await reports.listReports(userId);
    expect(list.filter((item) => !item.deleted).map((item) => item.sourceId).sort()).toEqual([
      "a_history", "attempt_one", "attempt_two", "c_history", "d_history", "legacy_session", "legacy_task",
    ]);
    expect(list.find((item) => item.id === deleted!.id)?.deleted).toBe(true);
    expect((await reports.readReport(userId, edited!.id))?.markdown).toContain("Keep this.");
    expect(await prisma.aiCallLog.count({ where: { userId } })).toBe(aiCalls);
    await prisma.historyRecord.create({ data: { id: "0_late_import", userId, type: "mock_interview", title: "Imported later", summary: "Saved", detail: "{}" } });
    expect((await reports.listReportPage(userId)).total).toBe(7);
    expect((await reports.backfillMissingReports(userId, { restart: true })).more).toBe(false);
    expect((await reports.listReportPage(userId)).total).toBe(8);
  });

  test("preserves legacy edited markdown when its migrated revision still equals the generated revision", async () => {
    const userId = "report_legacy_edit_owner";
    await prisma.user.create({ data: { id: userId } });
    const history = await prisma.historyRecord.create({ data: { userId, type: "mock_interview", title: "Legacy", summary: "Saved source", detail: "{}" } });
    const generated = await reports.ensureHistoryReport(userId, history.id);
    await fs.unlink(path.join(process.env.MIANJINGBAO_DATA_DIR!, "reports", generated!.fileName));
    await prisma.reportDocument.update({ where: { id: generated!.id }, data: {
      markdown: "# Legacy personal note", revision: generated!.revision, generatedRevision: generated!.revision,
      userEditedAt: null, sourceRoute: "", relatedLinksJson: "[]",
    } });
    expect((await reports.readReport(userId, generated!.id))?.edited).toBe(true);
    await reports.ensureHistoryReport(userId, history.id);
    const restored = await reports.readReport(userId, generated!.id);
    expect(restored?.markdown).toBe("# Legacy personal note");
    expect(restored?.edited).toBe(true);
    expect(restored?.sourceRoute).toBe(`/history?record=${history.id}`);
    expect((await reports.regenerateReport(userId, generated!.id))?.markdown).toBe("# Legacy personal note");
  });

  test("adopts an existing edited Markdown file when repairing a missing document row", async () => {
    const userId = "report_orphan_file_owner";
    await prisma.user.create({ data: { id: userId } });
    const source = await prisma.historyRecord.create({ data: { userId, type: "mock_interview", title: "Saved report", summary: "Stored source", detail: "{}" } });
    const report = await reports.ensureHistoryReport(userId, source.id);
    const file = path.join(process.env.MIANJINGBAO_DATA_DIR!, "reports", report!.fileName);
    await fs.writeFile(file, "# A file edited before upgrade");
    await prisma.reportDocument.delete({ where: { id: report!.id } });
    await reports.backfillMissingReports(userId, { restart: true });
    expect((await reports.readReport(userId, report!.id))?.markdown).toBe("# A file edited before upgrade");
  });

  test("drains report text and title typed during a close flush using the latest saved revision", async () => {
    // Execute the actual client helper; this Node suite deliberately keeps JSX preservation enabled.
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../components/history/report-library.tsx");
    const clientSource = ts.createSourceFile(file, await fs.readFile(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const declaration = clientSource.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "flushReportEdits");
    expect(declaration, "close flush must drain changes arriving while a previous save is in flight").toBeDefined();
    const code = ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified, declaration!, clientSource), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exported: Record<string, unknown> = {};
    vm.runInNewContext(code, { exports: exported });
    const flushReportEdits = exported.flushReportEdits as typeof import("../../components/history/report-library")["flushReportEdits"];
    const userId = "report_close_owner";
    await prisma.user.create({ data: { id: userId } });
    const source = await prisma.historyRecord.create({ data: { userId, type: "mock_interview", title: "Before", summary: "Stored", detail: "{}" } });
    const report = await reports.ensureHistoryReport(userId, source.id);
    const state = { current: { document: report, draft: "# First input", editing: true, renaming: true, renameValue: "First title" } };
    let writes = 0;
    await flushReportEdits(state, async (method, payload) => {
      writes += 1;
      const saved = method === "PUT"
        ? await reports.saveReport(userId, String(payload.id), String(payload.markdown), String(payload.revision))
        : await reports.renameReport(userId, String(payload.id), String(payload.title), String(payload.revision));
      if (writes === 1) state.current.draft = "# Latest input\n\nDo not lose this.";
      if (method === "PATCH" && state.current.renameValue === "First title") state.current.renameValue = "Latest title";
      return saved!;
    }, () => {});
    const saved = await reports.readReport(userId, report!.id);
    expect(saved?.markdown).toContain("Do not lose this.");
    expect(saved?.title).toBe("Latest title");
    expect(state.current.draft).toBe(saved?.markdown);
    expect(state.current.document?.revision).toBe(saved?.revision);
    expect(writes).toBe(4);
  });

  test("refuses deleting a report without a matching document version", async () => {
    const userId = "report_delete_version_owner";
    await prisma.user.create({ data: { id: userId } });
    const history = await prisma.historyRecord.create({ data: { userId, type: "mock_interview", title: "Keep", summary: "Saved", detail: "{}" } });
    const document = await reports.ensureHistoryReport(userId, history.id);
    await expect(reports.deleteReport(userId, document!.id, "")).rejects.toMatchObject({ code: "report_conflict" });
    expect(await reports.readReport(userId, document!.id)).not.toBeNull();
  });

  test("sorts migrated ISO dates and newly captured dates on the same timeline", async () => {
    const userId = "report_date_storage_owner";
    await prisma.user.create({ data: { id: userId } });
    await prisma.reportDocument.createMany({ data: [0, 1, 2].map((index) => ({
      id: `history-${(3000 + index).toString(16).padStart(32, "0")}`, userId, kind: "history", sourceId: `mixed_${index}`,
      title: `Mixed ${index}`, fileName: `mixed-${index}.md`, markdown: "# Saved", createdAt: new Date(`2026-01-0${index + 1}T00:00:00.000Z`),
    })) });
    await prisma.$executeRaw`UPDATE "ReportDocument" SET "createdAt" = '2026-01-02T00:00:00.000+00:00' WHERE "userId" = ${userId} AND "sourceId" = 'mixed_1'`;
    const first = await reports.listReportPage(userId, { limit: 2 });
    expect(first.reports.map((item) => item.sourceId)).toEqual(["mixed_2", "mixed_1"]);
    const second = await reports.listReportPage(userId, { limit: 2, cursor: first.nextCursor! });
    expect(second.reports.map((item) => item.sourceId)).toEqual(["mixed_0"]);
  });

  test("writes reports to the canonical data directory when DATA_DIR is unset", async () => {
    const canonical = await fs.mkdtemp(path.join(os.tmpdir(), "mjb-canonical-reports-"));
    const previousDataDir = process.env.MIANJINGBAO_DATA_DIR;
    vi.stubEnv("MIANJINGBAO_DATA_DIR", "");
    vi.doMock("./db-config", async (importOriginal) => ({
      ...await importOriginal<typeof import("./db-config")>(),
      resolveDataDirectory: () => canonical,
    }));
    try {
      vi.resetModules();
      const service = await import("./report-service");
      const userId = "report_canonical_path_owner";
      await prisma.user.create({ data: { id: userId } });
      const history = await prisma.historyRecord.create({ data: { userId, type: "mock_interview", title: "Canonical path", summary: "Saved source", detail: "{}" } });
      const report = await service.ensureHistoryReport(userId, history.id);
      await expect(fs.readFile(path.join(canonical, "reports", report!.fileName), "utf8")).resolves.toContain("Saved source");
    } finally {
      vi.doUnmock("./db-config");
      vi.stubEnv("MIANJINGBAO_DATA_DIR", previousDataDir);
      vi.resetModules();
      reports = await import("./report-service");
    }
  });
});
