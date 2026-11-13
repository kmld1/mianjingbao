import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { corsHeaders } from "../../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { AIError, httpStatusFor } from "@mianjingbao/ai";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getAiModelAccess } from "@/lib/server/ai-guard";
import { submitInterviewAnswer } from "@/lib/server/interview-session-service";

export const maxDuration = 60;
export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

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

    const body = await request.json();
    const { answer, locale, weakAreas } = body as {
      answer?: string;
      locale?: string;
      weakAreas?: string[];
    };
    const trimmedAnswer = typeof answer === "string" ? answer.trim() : "";
    if (!trimmedAnswer) {
      return NextResponse.json(errorResponse("answer_required", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const result = await submitInterviewAnswer(userId, id, trimmedAnswer, {
      locale,
      weakAreas: Array.isArray(weakAreas) ? weakAreas : [],
      isPaidUser: aiAccess.isPaidUser,
    });
    return NextResponse.json(successResponse(result), { headers: corsHeaders() });
  } catch (err) {
    console.error("Submit interview round error:", err);
    if (err instanceof Error && err.message === "session_not_found") {
      return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    if (err instanceof Error && (err.message === "session_not_active" || err.message === "round_already_answered")) {
      return NextResponse.json(errorResponse(err.message, "validation_error"), { status: 400, headers: corsHeaders() });
    }
    if (err instanceof AIError) {
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
