import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { withRateLimit } from "@/lib/api-middleware";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getRequestActionId, getStoredAttempt, recordRequestAttempt } from "@/lib/server/request-attempt-service";
import { assertGlobalAiEnabled, getAiModelAccess } from "@/lib/server/ai-guard";
import { classifyProviderError, httpStatusFor } from "@mianjingbao/ai";
import { getInterviewContext, buildInterviewSystemPrompt, generateFirstQuestion, createInterviewSession, getInterviewSession, type InterviewMode } from "@/lib/server/interview-session-service";

export const maxDuration = 60;
export const runtime = "nodejs";
const FAILED_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

const VALID_MODES: InterviewMode[] = ["technical", "hr", "pressure"];

export const POST = withRateLimit(5, 60000)(async (request: Request) => {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  let userId = "";
  let requestAction: "mock_interview" | "pressure_interview" = "mock_interview";
  let requestActionId: string | undefined;
  try {
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    userId = await getRequestUserId(request);
    const body = await request.json();
    const { mode, caseId, targetRole, totalRounds, pressureMode, companyStyle, locale, weakAreas } = body as {
      mode?: string;
      caseId?: string;
      targetRole?: string;
      totalRounds?: number;
      pressureMode?: string;
      companyStyle?: string;
      locale?: string;
      weakAreas?: string[];
    };

    if (!mode || !VALID_MODES.includes(mode as InterviewMode)) {
      return NextResponse.json(errorResponse("invalid_mode", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    if (caseId !== undefined && (typeof caseId !== "string" || !caseId.trim())) {
      return NextResponse.json(errorResponse("invalid_case_id", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const requestedContext = caseId ? await getInterviewContext(userId, { caseId, targetRole }) : null;
    if (requestedContext && !requestedContext.caseId) {
      return NextResponse.json(errorResponse("case_not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }

    requestAction = mode === "pressure" ? "pressure_interview" : "mock_interview";
    requestActionId = getRequestActionId(request, requestAction);
    const existingAttempt = await getStoredAttempt(userId, requestActionId);
    if (existingAttempt?.status === "success") {
      if (caseId) {
        const cachedId = (existingAttempt.data as { session?: { id?: string } } | undefined)?.session?.id;
        const cachedSession = cachedId ? await getInterviewSession(userId, cachedId) : null;
        if (cachedSession?.caseId !== caseId) {
          return NextResponse.json(errorResponse("interview_case_conflict", "conflict"), { status: 409, headers: corsHeaders() });
        }
      }
      return NextResponse.json(successResponse(existingAttempt.data), { headers: corsHeaders() });
    }
    if (existingAttempt?.status === "failed" && Date.now() - existingAttempt.createdAt < FAILED_ATTEMPT_TTL_MS) {
      return NextResponse.json(errorResponse(existingAttempt.error || "provider_timeout", "model_error"), { status: 504, headers: corsHeaders() });
    }

    const ctx = requestedContext ?? await getInterviewContext(userId, { targetRole });
    const aiAccess = await getAiModelAccess(userId);
    const outputLanguage = locale?.toLowerCase().startsWith("en") ? "English" : "简体中文";
    const systemPrompt = buildInterviewSystemPrompt(mode as InterviewMode, pressureMode || "standard", outputLanguage);

    const firstQuestionResult = await generateFirstQuestion(userId, systemPrompt, aiAccess, ctx, Array.isArray(weakAreas) ? weakAreas : []);

    const created = await createInterviewSession(userId, {
      mode: mode as InterviewMode,
      caseId: ctx.caseId || undefined,
      targetRole: ctx.targetRole || undefined,
      totalRounds,
      pressureMode,
      companyStyle,
      locale,
    }, ctx, firstQuestionResult.question, firstQuestionResult.providerMeta);

    const responseData = { session: created.session, firstQuestion: created.firstQuestion, providerMeta: created.providerMeta };
    await recordRequestAttempt(userId, requestAction, requestActionId, "success", { data: responseData });
    return NextResponse.json(successResponse(responseData), { headers: corsHeaders() });
  } catch (err) {
    console.error("Create interview session error:", err);
    const classified = classifyProviderError(err);
    if (classified.code === "AI_TIMEOUT") {
      if (userId) await recordRequestAttempt(userId, requestAction, requestActionId, "failed", { error: "provider_timeout" });
    }
    return NextResponse.json(errorResponse(classified.code, "model_error"), { status: httpStatusFor(classified.code), headers: corsHeaders() });
  }
});
