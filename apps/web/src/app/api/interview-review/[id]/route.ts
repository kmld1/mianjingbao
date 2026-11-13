import { NextResponse } from "next/server";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getInterviewReviewDetail } from "@/lib/server/interview-review-service";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** AI 面试复盘中心：单场完整详情（逐轮回答/反馈）。 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const userId = await getRequestUserId(request);
    const detail = await getInterviewReviewDetail(userId, id);
    if (!detail) {
      return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    return NextResponse.json(successResponse(detail), { headers: corsHeaders() });
  } catch (err) {
    console.error("Interview review detail error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
