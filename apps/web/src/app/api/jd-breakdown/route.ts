import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { corsHeaders } from "../cors";
import { JD_BREAKDOWN_SYSTEM_PROMPT, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { assertGlobalAiEnabled } from "@/lib/server/ai-guard";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  try {
    const userId = await getRequestUserId(request);
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    const body = await request.json();
    const { jdText } = body as { jdText: string; jobType?: string };

    if (!jdText || jdText.trim().length < 20) {
      return NextResponse.json(errorResponse("input_too_short", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    // JD 为 untrusted 用户数据，进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<string>({
      taskType: "jd_breakdown",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: JD_BREAKDOWN_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请将以下 JD 拆解为结构化信息，严格按系统提示的 JSON 结构输出。",
            data: [{ label: "job_description", content: jdText }],
          }),
        },
      ],
    });

    const content = completion.data;
    const parsed = safeParseJSON(content);

    if (parsed) {
      return NextResponse.json(successResponse({ result: parsed, sourceType: "ai_generated", confidence: "medium", lastVerifiedAt: null, providerMeta: { providerId: completion.meta.providerId, model: completion.meta.model, modelTier: completion.meta.modelTier, isFallback: completion.meta.fallbackUsed, routeReason: `${completion.meta.modelTier}_for_jd_breakdown` } }), { headers: corsHeaders() });
    }

    return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
  } catch (err) {
    console.error("JD breakdown error:", err);
    if (err instanceof AIError) {
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
