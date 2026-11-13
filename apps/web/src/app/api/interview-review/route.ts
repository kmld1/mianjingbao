import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { listInterviewReviews } from "@/lib/server/interview-review-service";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** AI 面试复盘中心：最近模拟面试列表（含逐轮摘要，只读不消耗配额）。 */
export const GET = withRateLimit(30, 60000)(async (request: Request) => {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Math.min(Number(searchParams.get("limit") ?? 30) || 30, 100);
    const userId = await getRequestUserId(request);
    const sessions = await listInterviewReviews(userId, limit);
    return NextResponse.json(successResponse({ sessions }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Interview review list error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
