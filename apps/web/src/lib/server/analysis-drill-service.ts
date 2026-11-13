import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { DrillResult, ScoreDimensions } from "@/lib/types";

const MAX_RESULTS = 100;
const MAX_ANSWER_CHARS = 20_000;
const MAX_FEEDBACK_CHARS = 20_000;
const MAX_VALUE_BYTES = 250_000;
const ANALYSIS_ID_PATTERN = /^[\w.:-]{1,200}$/;
const DRILL_TYPES = new Set(["star", "deep_dive", "knowledge", "pressure", "intro"]);

export class AnalysisDrillValidationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "AnalysisDrillValidationError";
  }
}

export type AnalysisDrillInput = Omit<DrillResult, "id" | "createdAt" | "drillIndex"> & {
  id?: string;
  drillIndex: number;
  createdAt?: string;
};

export interface SaveAnalysisDrillOptions {
  /** Legacy migration must not replace a result already saved in this library. */
  onlyIfMissing?: boolean;
}

function drillKey(userId: string, analysisId: string): string {
  return `analysis.drills.${userId}.${encodeURIComponent(analysisId)}`;
}

function isDimensions(value: unknown): value is ScoreDimensions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return ["logic", "expression", "professionalism", "structure", "depth"].every((key) => {
    const number = record[key];
    return typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 100;
  });
}

function normalizeResult(value: unknown): DrillResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id ||
      typeof record.analysisId !== "string" || !ANALYSIS_ID_PATTERN.test(record.analysisId) ||
      !Number.isSafeInteger(record.drillIndex) || (record.drillIndex as number) < 0 || (record.drillIndex as number) > 99 ||
      typeof record.drillType !== "string" || !DRILL_TYPES.has(record.drillType) ||
      typeof record.userAnswer !== "string" ||
      !Number.isSafeInteger(record.score) || (record.score as number) < 0 || (record.score as number) > 100 ||
      typeof record.feedback !== "string" ||
      typeof record.createdAt !== "string" || Number.isNaN(Date.parse(record.createdAt))) {
    return null;
  }
  return {
    id: record.id,
    analysisId: record.analysisId,
    drillIndex: record.drillIndex as number,
    drillType: record.drillType as DrillResult["drillType"],
    userAnswer: record.userAnswer,
    score: record.score as number,
    feedback: record.feedback,
    ...(isDimensions(record.dimensions) ? { dimensions: record.dimensions } : {}),
    createdAt: record.createdAt,
  };
}

function validateInput(input: AnalysisDrillInput): void {
  if (typeof input.analysisId !== "string" || !ANALYSIS_ID_PATTERN.test(input.analysisId)) {
    throw new AnalysisDrillValidationError("invalid_analysis_id", "analysisId 无效");
  }
  if (!Number.isSafeInteger(input.drillIndex) || input.drillIndex < 0 || input.drillIndex > 99) {
    throw new AnalysisDrillValidationError("invalid_drill_index", "专项练习序号无效");
  }
  if (typeof input.drillType !== "string" || !DRILL_TYPES.has(input.drillType)) {
    throw new AnalysisDrillValidationError("invalid_drill_type", "专项练习类型无效");
  }
  if (typeof input.userAnswer !== "string" || input.userAnswer.length > MAX_ANSWER_CHARS) {
    throw new AnalysisDrillValidationError("invalid_answer", "专项练习回答无效或过长");
  }
  if (!Number.isSafeInteger(input.score) || input.score < 0 || input.score > 100) {
    throw new AnalysisDrillValidationError("invalid_score", "专项练习评分无效");
  }
  if (typeof input.feedback !== "string" || input.feedback.length > MAX_FEEDBACK_CHARS) {
    throw new AnalysisDrillValidationError("invalid_feedback", "专项练习反馈无效或过长");
  }
  if (input.dimensions !== undefined && !isDimensions(input.dimensions)) {
    throw new AnalysisDrillValidationError("invalid_dimensions", "专项练习评分维度无效");
  }
  if (input.createdAt !== undefined && (typeof input.createdAt !== "string" || Number.isNaN(Date.parse(input.createdAt)))) {
    throw new AnalysisDrillValidationError("invalid_created_at", "专项练习完成时间无效");
  }
  if (input.id !== undefined && (typeof input.id !== "string" || input.id.length > 200)) {
    throw new AnalysisDrillValidationError("invalid_id", "专项练习记录编号无效");
  }
}

function parseResults(raw: string): DrillResult[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      const result = normalizeResult(entry);
      return result ? [result] : [];
    });
  } catch {
    return [];
  }
}

export async function listAnalysisDrills(userId: string, analysisId: string): Promise<DrillResult[]> {
  if (!ANALYSIS_ID_PATTERN.test(analysisId)) {
    throw new AnalysisDrillValidationError("invalid_analysis_id", "analysisId 无效");
  }
  const row = await prisma.appConfig.findUnique({ where: { key: drillKey(userId, analysisId) }, select: { value: true } });
  return row ? parseResults(row.value).sort((a, b) => (a.drillIndex ?? 0) - (b.drillIndex ?? 0)) : [];
}

export async function saveAnalysisDrill(
  userId: string,
  input: AnalysisDrillInput,
  options: SaveAnalysisDrillOptions = {},
): Promise<DrillResult[]> {
  validateInput(input);
  const key = drillKey(userId, input.analysisId);
  for (;;) {
    const row = await prisma.appConfig.findUnique({ where: { key }, select: { value: true } });
    if (!row) {
      await prisma.appConfig.upsert({
        where: { key },
        create: { key, value: "[]", category: "analysis-drills" },
        update: { category: "analysis-drills" },
      });
      continue;
    }
    const current = parseResults(row.value);
    const existing = current.findIndex((result) => result.drillIndex === input.drillIndex);
    if (existing >= 0 && options.onlyIfMissing) return current;

    const nextResult: DrillResult = {
      id: input.id || crypto.randomUUID(),
      analysisId: input.analysisId,
      drillIndex: input.drillIndex,
      drillType: input.drillType,
      userAnswer: input.userAnswer,
      score: input.score,
      feedback: input.feedback,
      ...(input.dimensions ? { dimensions: input.dimensions } : {}),
      createdAt: input.createdAt || new Date().toISOString(),
    };
    const next = existing >= 0
      ? current.map((result, index) => index === existing ? nextResult : result)
      : [...current, nextResult];
    next.sort((a, b) => (a.drillIndex ?? 0) - (b.drillIndex ?? 0));
    if (next.length > MAX_RESULTS) next.splice(0, next.length - MAX_RESULTS);

    const value = JSON.stringify(next);
    if (value.length > MAX_VALUE_BYTES) {
      throw new AnalysisDrillValidationError("ANALYSIS_DRILLS_TOO_LARGE", "专项练习记录超过大小上限");
    }
    const updated = await prisma.appConfig.updateMany({ where: { key, value: row.value }, data: { value } });
    if (updated.count === 1) return next;
  }
}