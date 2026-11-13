import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getAiModelAccess } from "@/lib/server/ai-guard";
import { compareInterviewSessions } from "@/lib/server/interview-review-service";

export const runtime = "nodejs";
export const maxDuration = 120;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** AI 对比两场模拟面试（Pro 权益；AI 失败回退纯规则对比）。 */
export const POST = withRateLimit(10, 60000)(async (request: Request) => {
  try {
    const userId = await getRequestUserId(request);
    const body = await request.json().catch(() => null);
    const sessionAId = String(body?.sessionAId ?? "");
    const sessionBId = String(body?.sessionBId ?? "");
    const locale = String(body?.locale ?? "");
    if (!sessionAId || !sessionBId || sessionAId === sessionBId) {
      return NextResponse.json(errorResponse("invalid_sessions", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const aiAccess = await getAiModelAccess(userId);
    if (!aiAccess.isPaidUser) {
      return NextResponse.json(errorResponse("upgrade_required", "payment_required"), { status: 403, headers: corsHeaders() });
    }

    const result = await compareInterviewSessions(userId, sessionAId, sessionBId, { locale, isPaidUser: true });
    return NextResponse.json(successResponse(result), { headers: corsHeaders() });
  } catch (err) {
    if (err instanceof Error && err.message === "interview_session_not_found") {
      return NextResponse.json(errorResponse("session_not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    console.error("Interview review compare error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
