import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { generateTrainingTasksFromMockInterview } from "@/lib/server/training-task-service";
import type { ScoreDimensions } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 30;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

interface MockInterviewDetail {
  status?: string;
  source?: string;
  version?: number;
  interviewType?: string;
  pressureMode?: string;
  dimensions?: Partial<ScoreDimensions>;
  strengths?: unknown;
  weaknesses?: unknown;
  suggestions?: unknown;
  drillPlan?: unknown;
  nextBestAction?: unknown;
  messages?: unknown;
  trainingError?: string;
  trainingLastAttemptAt?: string;
}

function parseDetail(raw: string): MockInterviewDetail {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as MockInterviewDetail) : {};
  } catch {
    return {};
  }
}

function toDrillPlan(value: unknown): Array<{ type: string; title: string; targetWeakness: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => ({
      type: typeof item.type === "string" ? item.type : "",
      title: typeof item.title === "string" ? item.title : "",
      targetWeakness: typeof item.targetWeakness === "string" ? item.targetWeakness : "",
    }));
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function toDimensionScores(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") return {};
  const result: Record<string, number> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) result[k] = v;
  }
  return result;
}

export async function POST(request: Request) {
  let userId = "";
  try {
    userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    const body = await request.json().catch(() => null);
    const historyRecordId = typeof body?.historyRecordId === "string" ? body.historyRecordId.trim() : "";
    if (!historyRecordId) {
      return NextResponse.json(errorResponse("historyRecordId is required", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const record = await prisma.historyRecord.findFirst({ where: { id: historyRecordId, userId } });
    if (!record) {
      return NextResponse.json(errorResponse("record not found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    if (record.type !== "mock_interview") {
      return NextResponse.json(errorResponse("invalid record type", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const detail = parseDetail(record.detail);
    if (detail.status !== "training_failed") {
      return NextResponse.json(errorResponse("record is not in training_failed state", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const existingTasksCount = await prisma.trainingPlan.count({
      where: { userId, sourceType: "mock_interview", sourceId: historyRecordId },
    });
    if (existingTasksCount > 0) {
      const updatedDetail: MockInterviewDetail = {
        ...detail,
        status: "completed",
        trainingError: undefined,
        trainingLastAttemptAt: new Date().toISOString(),
      };
      await prisma.historyRecord.update({
        where: { id: historyRecordId },
        data: { detail: JSON.stringify(updatedDetail) },
      });
      return NextResponse.json(successResponse({ createdCount: existingTasksCount, status: "completed", alreadyExists: true }), { headers: corsHeaders() });
    }

    const weaknesses = toStringArray(detail.weaknesses);
    const drillPlan = toDrillPlan(detail.drillPlan);
    const interviewType = typeof detail.interviewType === "string" ? detail.interviewType : undefined;
    const dimensions = toDimensionScores(detail.dimensions);
    const overallScore = record.score;

    let createdCount = 0;
    let trainingError = "";
    try {
      createdCount = await generateTrainingTasksFromMockInterview(userId, historyRecordId, {
        weaknesses,
        drillPlan,
        interviewType,
        dimensions,
        overallScore,
      });
    } catch (genErr) {
      trainingError = genErr instanceof Error ? genErr.message : String(genErr);
      console.error("[retry-from-history] generate failed:", trainingError);
    }

    if (createdCount === 0) {
      const updatedDetail: MockInterviewDetail = {
        ...detail,
        status: "training_failed",
        trainingError: trainingError || "no_training_tasks_generated",
        trainingLastAttemptAt: new Date().toISOString(),
      };
      await prisma.historyRecord.update({
        where: { id: historyRecordId },
        data: { detail: JSON.stringify(updatedDetail) },
      });
      return NextResponse.json(
        errorResponse(updatedDetail.trainingError || "no_training_tasks_generated", "internal_error"),
        { status: 500, headers: corsHeaders() },
      );
    }

    const updatedDetail: MockInterviewDetail = {
      ...detail,
      status: "completed",
      trainingError: undefined,
      trainingLastAttemptAt: new Date().toISOString(),
    };
    await prisma.historyRecord.update({
      where: { id: historyRecordId },
      data: { detail: JSON.stringify(updatedDetail) },
    });

    return NextResponse.json(successResponse({ createdCount, status: "completed" }), { headers: corsHeaders() });
  } catch (err) {
    console.error("[retry-from-history] error:", err instanceof Error ? err.message : String(err));
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
