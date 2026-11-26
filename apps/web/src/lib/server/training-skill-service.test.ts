import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let prisma: PrismaClient;
let service: typeof import("./training-skill-service");
let tasks: typeof import("./training-task-service");
let evidenceService: typeof import("./evidence-chain-service");
let reports: typeof import("./report-service");
let reportDataDir: string;
const userId = "skill_user";
const caseId = "skill_case";

beforeAll(async () => {
  const url = createTempDbUrl("skill");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  reportDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "mjb-report-test-"));
  vi.stubEnv("MIANJINGBAO_DATA_DIR", reportDataDir);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  service = await import("./training-skill-service");
  tasks = await import("./training-task-service");
  evidenceService = await import("./evidence-chain-service");

  await prisma.user.create({ data: { id: userId, name: "Skill User" } });
  await prisma.preparationCase.create({ data: { id: caseId, userId, company: "星海科技", role: "前端工程师" } });
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  await prisma.evidenceChain.deleteMany({ where: { userId } });
  await prisma.trainingPlan.deleteMany({ where: { userId } });
  await prisma.skillProfile.deleteMany({ where: { userId } });
  await prisma.reportDocument.deleteMany({ where: { userId } });
  await prisma.appConfig.deleteMany({ where: { category: "reports" } });
});

async function createSkillTask(questionKind: "original" | "transfer", status = "completed", questionText?: string) {
  return prisma.trainingPlan.create({
    data: {
      userId,
      caseId,
      title: questionKind === "transfer" ? "换题复测" : "原题练习",
      type: "skill_practice",
      status,
      targetWeakness: "个人贡献",
      sourceType: "skill_practice",
      sourceId: "initial",
      weaknessDimension: "personal_contribution",
      taskType: "star_rewrite",
      difficulty: "medium",
      priority: "high",
      skillKey: "personal_contribution",
      questionKind,
      questionText: questionText ?? (questionKind === "transfer" ? "换题问题" : "原题问题"),
      rubricKey: "personal_contribution",
      rubricVersion: "v1",
    },
  });
}

async function addEvidence(taskId: string, opts: {
  score: number;
  attemptKind: string;
  fingerprint: string;
  questionText?: string;
  scorerModel?: string;
  memoryStatus?: string;
  createdAt?: Date;
}) {
  return prisma.evidenceChain.create({
    data: {
      userId,
      taskId,
      caseId,
      dimension: "personal_contribution",
      score: opts.score,
      evidence: `观察 ${opts.score}`,
      feedback: "",
      improvement: "下一步",
      sourceKind: "training_attempt",
      scoreSource: "ai_scored",
      rubricKey: "personal_contribution",
      rubricVersion: "v1",
      questionText: opts.questionText ?? "问题",
      answerExcerpt: `回答 ${opts.score}`,
      questionDifficulty: "medium",
      scorerProviderId: "local",
      scorerModel: opts.scorerModel ?? "model-a",
      attemptKind: opts.attemptKind,
      questionFingerprint: opts.fingerprint,
      attemptFingerprint: `attempt-${opts.fingerprint}`,
      memoryStatus: opts.memoryStatus ?? "active",
      createdAt: opts.createdAt ?? new Date(opts.attemptKind === "transfer" ? "2026-11-03" : "2026-11-02"),
    },
  });
}

describe("training skill service", () => {
  test("skipping cannot overwrite an already completed task", async () => {
    const task = await createSkillTask("original", "completed");
    expect(await tasks.skipTrainingTask(userId, task.id, {})).toBeNull();
    expect((await prisma.trainingPlan.findUnique({ where: { id: task.id } }))?.status).toBe("completed");
  });

  test("concurrent self-assessment completion records one observation and profile increment", async () => {
    const task = await createSkillTask("original", "doing");
    const assessment = {
      score: 65, feedback: "scoreSource:self_reported\nevidence:I completed the exercise.", nextAction: "Practice again",
      provenance: { sourceKind: "training_attempt" as const, scoreSource: "self_reported" as const },
    };
    const results = await Promise.all([
      tasks.completeTrainingTask(userId, task.id, assessment),
      tasks.completeTrainingTask(userId, task.id, assessment),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await prisma.evidenceChain.count({ where: { userId, taskId: task.id } })).toBe(1);
    expect((await prisma.skillProfile.findFirst({ where: { userId } }))?.evidenceCount).toBe(1);
    const events = await prisma.eventLog.findMany({ where: { userId, event: "training_task_completed" } });
    expect(events.filter((event) => JSON.parse(event.meta).taskId === task.id)).toHaveLength(1);
  });

  test("a failed self-assessment evidence write rolls back completion", async () => {
    const task = await createSkillTask("original", "doing");
    await prisma.$executeRawUnsafe(`CREATE TRIGGER reject_test_evidence BEFORE INSERT ON EvidenceChain BEGIN SELECT RAISE(ABORT, 'test evidence failure'); END`);
    try {
      await expect(tasks.completeTrainingTask(userId, task.id, { score: 65, feedback: "Self assessment" }))
        .rejects.toThrow();
      expect((await prisma.trainingPlan.findUnique({ where: { id: task.id } }))?.status).toBe("doing");
      expect(await prisma.skillProfile.count({ where: { userId } })).toBe(0);
      const events = await prisma.eventLog.findMany({ where: { userId, event: "training_task_completed" } });
      expect(events.filter((event) => JSON.parse(event.meta).taskId === task.id)).toHaveLength(0);
    } finally {
      await prisma.$executeRawUnsafe("DROP TRIGGER reject_test_evidence");
    }
  });

  test("completed training creates one factual Markdown report and preserves edits across recovery", async () => {
    reports = await import("./report-service");
    const task = await createSkillTask("original", "doing", "Which action was yours?");
    const saved = await tasks.saveTrainingAttemptScore(userId, task.id, {
      score: 82, feedback: "Explained an individual decision", nextAction: "Verify the result",
      questionFingerprint: "report-question", attemptFingerprint: "report-answer", allowCompleted: false,
      requestFingerprint: "report-request", operationResult: {},
      provenance: { sourceKind: "training_attempt", scoreSource: "ai_scored", questionText: "Which action was yours?", answerExcerpt: "I chose the cache policy.", rubricKey: "personal_contribution", rubricVersion: "v1" },
    });
    expect(saved).toBeTruthy();
    expect(await prisma.reportDocument.count({ where: { userId } })).toBe(1);
    const list = await reports.listReports(userId);
    expect(list).toHaveLength(1);
    expect(list[0].id).toMatch(/^training-[a-f0-9]{32}$/);
    const document = await reports.readReport(userId, list[0].id);
    expect(document?.markdown).toContain("I chose the cache policy.");
    expect(document?.markdown).toContain("82");
    expect(document?.markdown).toContain("Verify the result");
    const file = path.join(reportDataDir, "reports", list[0].fileName);
    expect(await fs.readFile(file, "utf8")).toBe(document?.markdown);
    await reports.ensureTrainingReport(userId, task.id, saved!.attemptId);
    expect(await reports.listReports(userId)).toHaveLength(1);
    await fs.writeFile(file, "# My edited report\n\nA personal note.");
    await reports.ensureTrainingReport(userId, task.id, saved!.attemptId);
    const edited = await reports.readReport(userId, list[0].id);
    expect(edited?.markdown).toContain("A personal note.");
    await expect(reports.saveReport(userId, list[0].id, "stale overwrite", document!.revision)).rejects.toMatchObject({ code: "report_conflict" });
    await fs.unlink(file);
    expect((await reports.readReport(userId, list[0].id))?.markdown).toBe(edited?.markdown);
    expect(await reports.readReport("foreign-owner", list[0].id)).toBeNull();
    expect(await reports.readReport(userId, "../../outside")).toBeNull();
    await prisma.evidenceChain.update({ where: { id: saved!.attemptId }, data: { memoryStatus: "deleted" } });
    expect(await reports.listReports(userId)).toHaveLength(1);
  });

  test("renaming, deleting and explicitly regenerating a report keeps memory and source links separate", async () => {
    reports = await import("./report-service");
    const task = await createSkillTask("original", "doing", "What did you personally change?");
    const saved = await tasks.saveTrainingAttemptScore(userId, task.id, {
      score: 71, feedback: "Stored feedback", nextAction: "Add a measurable result",
      questionFingerprint: "lifecycle-question", attemptFingerprint: "lifecycle-answer", allowCompleted: false,
      requestFingerprint: "lifecycle-request", operationResult: {},
      provenance: { sourceKind: "training_attempt", scoreSource: "ai_scored", questionText: "What did you personally change?", answerExcerpt: "I led the migration.", rubricKey: "personal_contribution", rubricVersion: "v1" },
    });
    expect(saved?.reportId).toBeTruthy();
    const entry = (await reports.listReports(userId))[0];
    expect(entry.sourceRoute).toBe(`/training-center?taskId=${encodeURIComponent(task.id)}`);
    expect(entry.relatedLinks.some((link) => link.kind === "original")).toBe(true);

    const beforeRename = await reports.readReport(userId, entry.id);
    const renamed = await reports.renameReport(userId, entry.id, "我叫它迁移复盘", beforeRename!.revision);
    expect(renamed?.title).toBe("我叫它迁移复盘");
    expect(renamed?.markdown.startsWith("---")).toBe(true);
    expect(renamed?.markdown).toContain("# 我叫它迁移复盘");

    const current = await reports.readReport(userId, entry.id);
    await reports.deleteReport(userId, entry.id, current!.revision);
    const afterDelete = await reports.listReports(userId);
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].deleted).toBe(true);
    expect(await reports.ensureTrainingReport(userId, task.id, saved!.attemptId)).toBeNull();
    expect(await reports.readReport(userId, entry.id)).toBeNull();
    await expect(fs.access(path.join(reportDataDir, "reports", entry.fileName))).rejects.toBeTruthy();
    expect(await prisma.evidenceChain.count({ where: { userId, taskId: task.id, memoryStatus: "active" } })).toBe(1);

    const regenerated = await reports.regenerateReport(userId, entry.id);
    expect(regenerated?.markdown).toContain("I led the migration.");
    expect(regenerated?.title).toBe("我叫它迁移复盘");
    expect((await reports.listReports(userId)).find((item) => item.id === entry.id)?.deleted).toBe(false);
  });

  test("deleting a report rejects a stale revision after an external edit", async () => {
    reports = await import("./report-service");
    const task = await createSkillTask("original");
    const report = await reports.ensureTrainingReport(userId, task.id);
    const file = path.join(reportDataDir, "reports", report!.fileName);
    const externalMarkdown = "# External edit\n\nKeep the new personal note.";
    await fs.writeFile(file, externalMarkdown);

    await expect(reports.deleteReport(userId, report!.id, report!.revision))
      .rejects.toMatchObject({ code: "report_conflict" });
    expect(await fs.readFile(file, "utf8")).toBe(externalMarkdown);
    expect((await reports.readReport(userId, report!.id))?.markdown).toBe(externalMarkdown);
  });

  test("renaming a report preserves literal dollar replacement sequences", async () => {
    reports = await import("./report-service");
    const task = await createSkillTask("original");
    const report = await reports.ensureTrainingReport(userId, task.id);
    const renamed = await reports.renameReport(userId, report!.id, "Review $& and $'", report!.revision);

    expect(renamed?.title).toBe("Review $& and $'");
    expect(renamed?.markdown).toContain("\n# Review $& and $'\n");
  });

  test("legacy history reports are generated on demand without model calls and are editable", async () => {
    reports = await import("./report-service");
    const history = await prisma.historyRecord.create({ data: {
      userId, type: "mock_interview", title: "Old session", summary: "Saved summary", score: 73,
      detail: JSON.stringify({ rounds: [{ question: "Old question", answer: "Stored answer", score: 73, feedback: "Stored feedback" }], nextBestAction: "Practice once" }),
    } });
    const report = await reports.ensureHistoryReport(userId, history.id);
    expect(report?.markdown).toContain("Stored answer");
    await prisma.historyRecord.update({ where: { id: history.id }, data: { summary: "Refreshed stored assessment" } });
    const refreshed = await reports.ensureHistoryReport(userId, history.id);
    expect(refreshed?.markdown).toContain("Refreshed stored assessment");
    const saved = await reports.saveReport(userId, report!.id, "# Notes\n\n<script>alert(1)</script>", refreshed!.revision);
    expect(saved?.markdown).toContain("<script>");
    await prisma.historyRecord.update({ where: { id: history.id }, data: { summary: "Another assessment" } });
    expect((await reports.ensureHistoryReport(userId, history.id))?.markdown).toContain("# Notes");
    expect(await reports.ensureHistoryReport("foreign-owner", history.id)).toBeNull();
    await prisma.historyRecord.delete({ where: { id: history.id } });
    expect((await reports.readReport(userId, report!.id))?.markdown).toContain("# Notes");
  });

  test("a revision retains its parent's question and can compare its linked answer", async () => {
    const original = await createSkillTask("transfer", "completed", "The completed transfer question");
    const source = await addEvidence(original.id, { score: 62, attemptKind: "transfer", fingerprint: "q-transfer" });
    const revision = await service.createRevisionTask(userId, original.id);
    expect(revision?.questionText).toBe(original.questionText);
    expect(revision?.sourceObservationId).toBe(source.id);
    await addEvidence(revision!.id, { score: 80, attemptKind: "revision", fingerprint: "q-transfer", createdAt: new Date("2026-11-04") });
    const comparisons = await evidenceService.getEvidenceComparisons(userId, { caseId });
    expect(comparisons[0]?.delta).toBe(18);
  });
  test("reading an empty workbench does not create a standalone task", async () => {
    const state = await service.ensureSkillPracticeTask(userId, { createTask: false });
    expect(state.nextTask).toBeNull();
    expect(await prisma.trainingPlan.count({ where: { userId } })).toBe(0);
  });

  test("only pairs a transfer with the linked, earlier observation", async () => {
    const original = await createSkillTask("original");
    const transfer = await createSkillTask("transfer");
    const baseline = await addEvidence(original.id, { score: 62, attemptKind: "initial", fingerprint: "q-original", createdAt: new Date("2026-11-02") });
    await prisma.trainingPlan.update({ where: { id: transfer.id }, data: { parentTaskId: original.id, sourceObservationId: baseline.id } });
    await addEvidence(transfer.id, { score: 78, attemptKind: "transfer", fingerprint: "q-transfer", createdAt: new Date("2026-11-03") });
    await addEvidence(original.id, { score: 98, attemptKind: "revision", fingerprint: "q-later", createdAt: new Date("2026-11-04") });

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.transferComparison?.original.attemptId).toBe(baseline.id);
    expect(state.transferComparison?.delta).toBe(16);
  });

  test("regrading a deleted answer cannot restore it to memory", async () => {
    const original = await createSkillTask("original");
    const evidence = await addEvidence(original.id, { score: 60, attemptKind: "initial", fingerprint: "q-original" });
    await service.updateSkillMemory(userId, evidence.id, "delete");
    await expect(tasks.saveTrainingAttemptScore(userId, original.id, {
      score: 90, feedback: "New model feedback", nextAction: "Retry",
      questionFingerprint: "q-original", attemptFingerprint: "attempt-q-original",
      allowCompleted: true, requestFingerprint: "rescore", operationResult: {},
      provenance: { sourceKind: "training_attempt", scoreSource: "ai_scored" },
    })).rejects.toBeInstanceOf(tasks.DeletedTrainingObservationError);

    expect(await service.listSkillMemory(userId, { caseId })).toEqual([]);
    expect(await prisma.skillProfile.count({ where: { userId } })).toBe(0);
  });
  test("creates an original practice when no evidence exists", async () => {
    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.status).toBe("unverified");
    expect(state.nextTask?.questionKind).toBe("original");
    expect(state.nextTask?.questionText).toContain("项目");
    expect(state.rubric.criteria.length).toBe(3);
  });

  test("after the original, creates a transfer question with the same rubric and difficulty", async () => {
    const original = await createSkillTask("original");
    await addEvidence(original.id, { score: 62, attemptKind: "initial", fingerprint: "q-original", questionText: "原题问题" });

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.status).toBe("waiting_transfer");
    expect(state.nextTask?.questionKind).toBe("transfer");
    expect(state.nextTask?.questionText).not.toBe("原题问题");
    expect(state.nextTask?.rubricKey).toBe("personal_contribution");
    expect(state.nextTask?.difficulty).toBe("medium");
  });

  test("comparable transfer evidence produces a verified conclusion and delta", async () => {
    const original = await createSkillTask("original");
    const transfer = await createSkillTask("transfer");
    const source = await addEvidence(original.id, { score: 62, attemptKind: "initial", fingerprint: "q-original", questionText: "原题问题" });
    await prisma.trainingPlan.update({ where: { id: transfer.id }, data: { parentTaskId: original.id, sourceObservationId: source.id } });
    await addEvidence(transfer.id, { score: 78, attemptKind: "transfer", fingerprint: "q-transfer", questionText: "换题问题" });

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.status).toBe("verified");
    expect(state.transferComparison?.delta).toBe(16);
    expect(state.transferComparison?.original.attemptId).toBeTruthy();
    expect(state.transferComparison?.transfer.attemptId).toBeTruthy();
    expect(state.recommendation).toBe("reduce_priority");
    expect(state.nextReason).toContain("62");
    expect(state.nextReason).toContain("78");
    expect(state.evidenceBasis.filter((item) => item.used).map((item) => item.score).sort()).toEqual([62, 78]);
  });

  test("a transfer that does not hold up keeps practice priority instead of verifying", async () => {
    const original = await createSkillTask("original");
    const transfer = await createSkillTask("transfer");
    const source = await addEvidence(original.id, { score: 78, attemptKind: "initial", fingerprint: "q-original", questionText: "原题问题" });
    await prisma.trainingPlan.update({ where: { id: transfer.id }, data: { parentTaskId: original.id, sourceObservationId: source.id } });
    await addEvidence(transfer.id, { score: 64, attemptKind: "transfer", fingerprint: "q-transfer", questionText: "换题问题" });

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.status).toBe("waiting_transfer");
    expect(state.recommendation).toBe("practice_again");
    expect(state.nextReason).toContain("64");
    expect(state.evidenceBasis.find((item) => item.attemptId === source.id)?.used).toBe(true);
  });

  test("an equal low score stays comparable without reducing practice priority", async () => {
    const original = await createSkillTask("original");
    const transfer = await createSkillTask("transfer");
    const source = await addEvidence(original.id, { score: 42, attemptKind: "initial", fingerprint: "q-original" });
    await prisma.trainingPlan.update({ where: { id: transfer.id }, data: { parentTaskId: original.id, sourceObservationId: source.id } });
    await addEvidence(transfer.id, { score: 42, attemptKind: "transfer", fingerprint: "q-transfer" });

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.transferComparison?.delta).toBe(0);
    expect(state.status).toBe("waiting_transfer");
    expect(state.nextReasonKey).toBe("unchanged");
    expect(state.recommendation).toBe("practice_again");
    expect(state.evidenceBasis.filter((item) => item.used)).toHaveLength(2);
  });

  test("different scoring models are not comparable", async () => {
    const original = await createSkillTask("original");
    const transfer = await createSkillTask("transfer");
    const source = await addEvidence(original.id, { score: 62, attemptKind: "initial", fingerprint: "q-original" });
    await prisma.trainingPlan.update({ where: { id: transfer.id }, data: { parentTaskId: original.id, sourceObservationId: source.id } });
    await addEvidence(transfer.id, { score: 90, attemptKind: "transfer", fingerprint: "q-transfer", scorerModel: "model-b" });

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.status).toBe("waiting_transfer");
    expect(state.transferComparison).toBeNull();
    expect(state.recommendation).toBe("verify_transfer");
    expect(state.evidenceBasis.some((item) => item.attemptKind === "transfer" && !item.used)).toBe(true);
  });

  test("excluding an observation removes it from recommendations and recalculates the profile", async () => {
    const original = await createSkillTask("original");
    const transfer = await createSkillTask("transfer");
    const originalEvidence = await addEvidence(original.id, { score: 62, attemptKind: "initial", fingerprint: "q-original" });
    await prisma.trainingPlan.update({ where: { id: transfer.id }, data: { parentTaskId: original.id, sourceObservationId: originalEvidence.id } });
    await addEvidence(transfer.id, { score: 78, attemptKind: "transfer", fingerprint: "q-transfer" });

    const before = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(before.status).toBe("verified");

    const updated = await service.updateSkillMemory(userId, originalEvidence.id, "exclude");
    expect(updated?.memoryStatus).toBe("excluded");

    const after = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(after.status).toBe("unverified");
    expect(after.observations.every((item) => item.memoryStatus === "active")).toBe(true);

    const profile = await prisma.skillProfile.findUnique({
      where: { userId_skillKey: { userId, skillKey: "personal_contribution" } },
    });
    expect(profile?.evidenceCount).toBe(1);
  });

  test("correcting and deleting an observation keep history compatible", async () => {
    const original = await createSkillTask("original");
    const evidence = await addEvidence(original.id, { score: 60, attemptKind: "initial", fingerprint: "q-original" });

    const corrected = await service.updateSkillMemory(userId, evidence.id, "correct", {
      evidence: "用户修正后的观察",
      userNote: "补充说明",
    });
    expect(corrected?.evidence).toBe("用户修正后的观察");
    expect(corrected?.userNote).toBe("补充说明");
    expect(corrected?.userCorrectedAt).toBeTruthy();

    await service.updateSkillMemory(userId, evidence.id, "delete");
    expect(await prisma.evidenceChain.findUnique({ where: { id: evidence.id } })).toMatchObject({ memoryStatus: "deleted", evidence: "", answerExcerpt: null, userNote: "" });
    expect(await service.listSkillMemory(userId)).toEqual([]);
    expect(await prisma.skillProfile.count({ where: { userId } })).toBe(0);

    const state = await service.ensureSkillPracticeTask(userId, { caseId });
    expect(state.status).toBe("unverified");
  });
});
