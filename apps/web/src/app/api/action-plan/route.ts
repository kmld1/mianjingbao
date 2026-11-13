import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { ActionPlanSchema } from "@/lib/schemas";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { ACTION_PLAN_SYSTEM_PROMPT, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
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
    const { analysisResult, jobType, analysisId } = body as { analysisResult: Record<string, unknown>; jobType?: string; analysisId?: string };

    if (!analysisResult) {
      return NextResponse.json(errorResponse("no_analysis_result", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const safeResult: Record<string, unknown> = {};
    const allowedKeys = ["overallScore", "dimensions", "strengths", "weaknesses", "suggestions", "summary", "nextBestAction"];
    for (const key of allowedKeys) {
      if (analysisResult[key] !== undefined) {
        safeResult[key] = analysisResult[key];
      }
    }

    // 分析结果为 untrusted 用户数据，进 data block；system 只放角色/规则/输出协议
    const result = await runAI<string>({
      taskType: "action_plan",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: ACTION_PLAN_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: `岗位类型：${jobType || "通用"}\n请根据以上分析结果生成改进行动计划。`,
            data: [{ label: "analysis_result", content: JSON.stringify(safeResult, null, 2) }],
          }),
        },
      ],
    });

    const raw = result.data;
    const parsed = safeParseJSON(raw);

    if (parsed) {
      const validated = ActionPlanSchema.safeParse(parsed);
      const planData = validated.success ? validated.data : parsed;

      if (analysisId) {
        try {
          await prisma.analysis.update({
            where: { id: analysisId },
            data: { actionPlan: JSON.stringify(planData) },
          });
        } catch (err) {
          console.error("Update action plan in DB failed:", err);
        }
      }

      return NextResponse.json(successResponse({ ...planData, providerMeta: { providerId: result.meta.providerId, model: result.meta.model, modelTier: result.meta.modelTier, isFallback: result.meta.fallbackUsed, routeReason: `${result.meta.modelTier}_for_action_plan` } }), { headers: corsHeaders() });
    }

    return NextResponse.json(errorResponse("plan_generation_failed", "model_error"), { status: 500, headers: corsHeaders() });
  } catch (err) {
    console.error("Action plan error:", err);
    if (err instanceof AIError) {
      // 迁移前语义保持：未配置 → 503 apiKeyMissing；超时 → 504 timeout
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      if (err.code === "AI_TIMEOUT") {
        return NextResponse.json(errorResponse("timeout", "model_error"), { status: 504, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
