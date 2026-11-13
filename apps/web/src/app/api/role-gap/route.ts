import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { corsHeaders } from "../cors";
import { ROLE_GAP_SYSTEM_PROMPT, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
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
    const { resumeText, jdText } = body as { resumeText: string; jdText: string };

    if (!resumeText || !jdText) {
      return NextResponse.json(errorResponse("missing_fields", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    // 简历与 JD 为 untrusted 用户数据，进 data block；system 只放角色/规则/输出协议
    const result = await runAI<string>({
      taskType: "role_gap",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: ROLE_GAP_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请对比以下简历与 JD，严格按系统提示的 JSON 结构输出岗位差距分析。",
            data: [
              { label: "resume", content: resumeText },
              { label: "job_description", content: jdText },
            ],
          }),
        },
      ],
    });

    const content = result.data;
    const parsed = safeParseJSON(content);

    if (parsed) {
      return NextResponse.json(successResponse({ result: parsed, sourceType: "ai_generated", confidence: "medium", lastVerifiedAt: null, providerMeta: { providerId: result.meta.providerId, model: result.meta.model, modelTier: result.meta.modelTier, isFallback: result.meta.fallbackUsed, routeReason: `${result.meta.modelTier}_for_role_gap` } }), { headers: corsHeaders() });
    }

    return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
  } catch (err) {
    console.error("Role gap error:", err);
    if (err instanceof AIError) {
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
