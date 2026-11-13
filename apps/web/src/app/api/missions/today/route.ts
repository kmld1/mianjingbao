import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { ensureTodayMission } from "@/lib/server/mission-service";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** 今日作战计划（惰性生成：无则规则生成，有则重算完成度）。 */
export const GET = withRateLimit(30, 60000)(async (request: Request) => {
  try {
    const userId = await getRequestUserId(request);
    const mission = await ensureTodayMission(userId);
    return NextResponse.json(successResponse(mission), { headers: corsHeaders() });
  } catch (err) {
    console.error("Mission today error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
