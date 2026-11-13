import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { corsHeaders } from "../cors";
import { GROWTH_SYSTEM_PROMPTS, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { prisma } from "@/lib/prisma";
import { getRequestUserId } from "@/lib/server/auth-service";
import { assertGlobalAiEnabled } from "@/lib/server/ai-guard";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function GET() {
  try {
    const totalUsers = await prisma.user.count();
    const totalEvents = await prisma.eventLog.count();
    const totalAnalyses = await prisma.analysis.count();
    const totalOrders = await prisma.paymentLog.count();
    const successfulOrders = await prisma.paymentLog.count({ where: { status: "success" } });
    const totalRevenue = await prisma.paymentLog.aggregate({ where: { status: "success" }, _sum: { amount: true } });

    const eventBreakdown = await prisma.eventLog.groupBy({
      by: ["event"],
      _count: true,
      orderBy: { _count: { event: "desc" } },
      take: 20,
    });

    const todayStart = new Date(new Date().toDateString());
    const todayEvents = await prisma.eventLog.count({ where: { createdAt: { gte: todayStart } } });
    const todayAnalyses = await prisma.analysis.count({ where: { createdAt: { gte: todayStart } } });

    return NextResponse.json(successResponse({
      totalUsers,
      totalEvents,
      totalAnalyses,
      totalOrders,
      successfulOrders,
      totalRevenue: totalRevenue._sum.amount ?? 0,
      todayEvents,
      todayAnalyses,
      eventBreakdown: eventBreakdown.map(e => ({ event: e.event, count: e._count })),
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("[growth GET] Error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  try {
    const userId = await getRequestUserId(req);
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    const body = await req.json();
    const { type, context } = body as { type: string; context?: string };

    const systemPrompt = GROWTH_SYSTEM_PROMPTS[type];
    if (!systemPrompt) {
      return NextResponse.json(errorResponse("invalid_type", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const userContent = context || (type === "referral_copy" ? "为面经宝面试教练系统生成一条分享文案" : "");

    // context（用户数据）进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<string>({
      taskType: "growth",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: buildDataUserMessage({ instruction: "请严格按系统提示输出 JSON 文案。", data: userContent ? [{ label: "user_context", content: userContent }] : [] }) },
      ],
    });

    const raw = completion.data;
    const parsed = safeParseJSON(raw);

    return NextResponse.json(successResponse({ result: parsed || { raw }, providerMeta: { providerId: completion.meta.providerId, model: completion.meta.model, modelTier: completion.meta.modelTier, isFallback: completion.meta.fallbackUsed, routeReason: `${completion.meta.modelTier}_for_growth` } }), { headers: corsHeaders() });
  } catch (error) {
    console.error("[growth] Error:", error);
    if (error instanceof AIError) {
      // 迁移前语义保持：未配置 → 500 api_key_missing
      if (error.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("api_key_missing", "model_error"), { status: 500, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(error.code, "model_error"), { status: httpStatusFor(error.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
