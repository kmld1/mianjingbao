import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/api-middleware";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { computeOfferReadiness } from "@/lib/server/offer-readiness-service";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** 岗位竞争力评分（纯规则重算，只读不消耗配额）。 */
export const GET = withRateLimit(30, 60000)(async (request: Request) => {
  try {
    const userId = await getRequestUserId(request);
    const readiness = await computeOfferReadiness(userId);
    return NextResponse.json(successResponse(readiness), { headers: corsHeaders() });
  } catch (err) {
    console.error("Offer readiness GET error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
