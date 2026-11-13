import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getCareerStrategy, getTodayCoachAdvice } from "@/lib/server/career-coach-service";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** 获取 AI 职业教练策略与今日建议（只读，不消耗配额）。 */
export const GET = withRateLimit(30, 60000)(async (request: Request) => {
  try {
    const userId = await getRequestUserId(request);
    const [strategy, todayAdvice] = await Promise.all([
      getCareerStrategy(userId),
      getTodayCoachAdvice(userId),
    ]);
    return NextResponse.json(successResponse({ strategy, todayAdvice }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Career coach GET error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
