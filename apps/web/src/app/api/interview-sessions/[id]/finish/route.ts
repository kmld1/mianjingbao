import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { corsHeaders } from "../../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { AIError, httpStatusFor } from "@mianjingbao/ai";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getAiModelAccess } from "@/lib/server/ai-guard";
import { completeInterviewSession } from "@/lib/server/interview-session-service";
import { prisma } from "@/lib/prisma";

export const maxDuration = 60;
export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** 主动提前结束面试：基于已答轮次生成完整报告并闭环。 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  try {
    const { id } = await params;
    const userId = await getRequestUserId(request);
    const aiAccess = await getAiModelAccess(userId);

    const session = await prisma.interviewSession.findFirst({ where: { id, userId } });
    if (!session) {
      return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    if (session.status !== "active" && session.status !== "completed") {
      return NextResponse.json(errorResponse("session_not_active", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const body = await request.json().catch(() => null);
    const locale = body?.locale as string | undefined;

    const report = await completeInterviewSession(userId, id, { locale, isPaidUser: aiAccess.isPaidUser });
    return NextResponse.json(successResponse({ report }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Finish interview session error:", err);
    if (err instanceof AIError) {
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
