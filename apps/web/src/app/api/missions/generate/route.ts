import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getAiModelAccess } from "@/lib/server/ai-guard";
import { regenerateMissionWithAI } from "@/lib/server/mission-service";

export const runtime = "nodejs";
export const maxDuration = 120;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** AI 重写今日作战计划（失败回退规则生成，不消耗配额）。 */
export const POST = withRateLimit(5, 60000)(async (request: Request) => {
  try {
    const userId = await getRequestUserId(request);
    const body = await request.json().catch(() => null);
    const locale = String(body?.locale ?? "");
    const aiAccess = await getAiModelAccess(userId);
    const result = await regenerateMissionWithAI(userId, { locale, isPaidUser: aiAccess.isPaidUser });
    return NextResponse.json(successResponse(result), { headers: corsHeaders() });
  } catch (err) {
    console.error("Mission generate error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
