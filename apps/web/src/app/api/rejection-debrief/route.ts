import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { corsHeaders } from "../cors";
import { REJECTION_DEBRIEF_SYSTEM_PROMPT, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { ensureAiFeatureEnabled } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromRejectionDebrief } from "@/lib/server/training-task-service";
import { prisma } from "@/lib/prisma";
import { captureHistoryReport } from "@/lib/server/report-service";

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
    const aiDisabled = await ensureAiFeatureEnabled("rejectionDebrief", corsHeaders());
    if (aiDisabled) return aiDisabled;
    const userId = await getRequestUserId(request);
    const body = await request.json();
    const { company, round, questions, answers, feltWrong } = body as {
      company: string;
      round: string;
      questions: string;
      answers: string;
      feltWrong: string;
    };

    if (!questions || !answers) {
      return NextResponse.json(errorResponse("missing_fields", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    // 公司/问题/回答等 untrusted 用户数据全部进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<string>({
      taskType: "rejection_debrief",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: REJECTION_DEBRIEF_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请基于以下面试记录进行深度复盘，严格按系统提示的 JSON 结构输出。",
            data: [
              { label: "interview_context", content: `公司：${company || "未提供"}\n轮次：${round || "未提供"}` },
              { label: "question_asked", content: questions },
              { label: "user_answer", content: answers },
              { label: "felt_wrong", content: feltWrong || "不确定" },
            ],
          }),
        },
      ],
    });

    const content = completion.data;
    const parsed = safeParseJSON(content);

    if (parsed) {
      const record = await prisma.failureDebrief.create({
        data: {
          company: company || "",
          role: "",
          round: round || "",
          format: "",
          questionAsked: questions || "",
          userAnswer: answers || "",
          stuckPoint: feltWrong || "",
          result: "rejected",
          feeling: "",
          topReasons: JSON.stringify([]),
          biggestConcern: String((parsed as Record<string, unknown>).whyFailed || ""),
          riskySnippets: JSON.stringify([(parsed as Record<string, unknown>).mostDangerousLine || ""].filter(Boolean)),
          howToRedo: String((parsed as Record<string, unknown>).howToRedo || ""),
          nextTraining: String((parsed as Record<string, unknown>).howToAvoid || ""),
          needStarRewrite: false,
          needCompanyTraining: false,
          shareCardCopy: String((parsed as Record<string, unknown>).shareCardCopy || ""),
          userId,
        },
      });

      const history = await prisma.historyRecord.create({
        data: {
          type: "rejection_debrief",
          title: `拒信复盘 - ${company || "未提供"} ${round || ""}`.trim(),
          summary: String((parsed as Record<string, unknown>).whyFailed || (parsed as Record<string, unknown>).interviewerIntent || "").slice(0, 200),
          score: 0,
          detail: JSON.stringify(parsed),
          userId,
        },
      }).catch((err) => { console.error("Rejection debrief historyRecord create failed:", err); return null; });
      if (history) void captureHistoryReport(userId, history.id);

      await generateTrainingTasksFromRejectionDebrief(userId, record.id, {
        nextTraining: String((parsed as Record<string, unknown>).howToAvoid || ""),
        needStarRewrite: false,
        howToRedo: String((parsed as Record<string, unknown>).howToRedo || ""),
        biggestConcern: String((parsed as Record<string, unknown>).whyFailed || ""),
        riskySnippets: [String((parsed as Record<string, unknown>).mostDangerousLine || "")].filter(Boolean),
      });

      const generatedTrainingTasks = await prisma.trainingPlan.findMany({
        where: { sourceId: record.id, sourceType: "failure_debrief", userId },
        select: { id: true, title: true, taskType: true, weaknessDimension: true, priority: true, status: true },
      });

      return NextResponse.json(successResponse({ result: parsed, recordId: record.id, generatedTrainingTasks, providerMeta: { providerId: completion.meta.providerId, model: completion.meta.model, modelTier: completion.meta.modelTier, isFallback: completion.meta.fallbackUsed, routeReason: `${completion.meta.modelTier}_for_rejection_debrief` } }), { headers: corsHeaders() });
    }

    return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
  } catch (err) {
    console.error("Rejection debrief error:", err);
    if (err instanceof AIError) {
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
