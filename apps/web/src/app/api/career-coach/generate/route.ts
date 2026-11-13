import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { prisma } from "@/lib/prisma";
import { getAiModelAccess } from "@/lib/server/ai-guard";
import { generateCareerStrategy, getCareerStrategy, getTodayCoachAdvice } from "@/lib/server/career-coach-service";

export const maxDuration = 60;
export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** 生成/刷新 AI 职业教练策略（每日限 1 次，幂等；无目标岗位时返回 400）。 */
export const POST = withRateLimit(5, 60000)(async (request: Request) => {
  try {
    const userId = await getRequestUserId(request);
    const aiAccess = await getAiModelAccess(userId);

    const body = await request.json().catch(() => null);
    const locale = body?.locale as string | undefined;
    const weakAreas = Array.isArray(body?.weakAreas) ? (body.weakAreas as string[]) : [];

    const goal = await prisma.careerGoal.findFirst({
      where: { userId, status: "active" },
      orderBy: { updatedAt: "desc" },
    });
    if (!goal) {
      return NextResponse.json(errorResponse("career_goal_required", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    // 每日 1 次幂等：当天已生成则直接返回现有策略
    const todayKey = `career_coach_generate_${dateKey(new Date())}`;
    const todayEvent = await prisma.eventLog.findUnique({
      where: { id: `coach_gen_${userId}_${todayKey}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 180) },
    });
    if (todayEvent) {
      const existing = await getCareerStrategy(userId);
      const existingAdvice = await getTodayCoachAdvice(userId);
      return NextResponse.json(successResponse({ strategy: existing, todayAdvice: existingAdvice, source: "cached", regenerated: false }), { headers: corsHeaders() });
    }

    const result = await generateCareerStrategy(userId, { locale, isPaidUser: aiAccess.isPaidUser, weakAreas });

    await prisma.eventLog.upsert({
      where: { id: `coach_gen_${userId}_${todayKey}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 180) },
      update: {},
      create: {
        id: `coach_gen_${userId}_${todayKey}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 180),
        userId,
        event: "career_coach_generate",
        meta: JSON.stringify({ date: todayKey, source: result.source, ts: Date.now() }),
      },
    });

    const todayAdvice = await getTodayCoachAdvice(userId);
    return NextResponse.json(successResponse({ ...result, todayAdvice }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Career coach generate error:", err);
    const { classifyProviderError, httpStatusFor } = await import("@mianjingbao/ai");
    const classified = classifyProviderError(err);
    return NextResponse.json(errorResponse(classified.code, "model_error"), { status: httpStatusFor(classified.code), headers: corsHeaders() });
  }
});
