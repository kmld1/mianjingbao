import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { corsHeaders } from "../cors";
import { COMPANY_STYLE_SYSTEM_PROMPT, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { ensureAiFeatureEnabled } from "@/lib/server/ai-guard";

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
    const aiDisabled = await ensureAiFeatureEnabled("companyStyle", corsHeaders());
    if (aiDisabled) return aiDisabled;
    const userId = await getRequestUserId(request);
    const body = await request.json();
    const { companyName, industry, jobType } = body as { companyName: string; industry?: string; jobType?: string };

    if (!companyName) {
      return NextResponse.json(errorResponse("missing_company", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    // 公司/行业/岗位为 untrusted 用户数据，进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<string>({
      taskType: "company_style",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: COMPANY_STYLE_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请基于以下公司信息输出面试风格画像，严格按系统提示的 JSON 结构输出。",
            data: [{ label: "company_target", content: `公司：${companyName}${industry ? `\n行业：${industry}` : ""}${jobType ? `\n岗位：${jobType}` : ""}` }],
          }),
        },
      ],
    });

    const content = completion.data;
    const parsed = safeParseJSON(content);

    if (parsed) {
      return NextResponse.json(successResponse({ result: parsed, sourceType: "ai_generated", confidence: "medium", lastVerifiedAt: null, providerMeta: { providerId: completion.meta.providerId, model: completion.meta.model, modelTier: completion.meta.modelTier, isFallback: completion.meta.fallbackUsed, routeReason: `${completion.meta.modelTier}_for_company_style` } }), { headers: corsHeaders() });
    }

    return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
  } catch (err) {
    console.error("Company style error:", err);
    if (err instanceof AIError) {
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
