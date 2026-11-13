import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { successResponse, errorResponse, type ErrorCode } from "@/lib/api-contract";
import { OUTCOME_ANALYSIS_SYSTEM_PROMPT, buildDataUserMessage, AIError } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getRequestActionId, getStoredAttempt, recordRequestAttempt } from "@/lib/server/request-attempt-service";
import { assertGlobalAiEnabled } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromOutcome } from "@/lib/server/training-task-service";
import { prisma } from "@/lib/prisma";
import { safeParseJSON } from "@/lib/json-parser";
import { OutcomeAnalysisSchema } from "@/lib/schemas";
import { captureHistoryReport } from "@/lib/server/report-service";

export const maxDuration = 60;
export const runtime = "nodejs";
const FAILED_ATTEMPT_TTL_MS = 10 * 60 * 1000;

type OutcomeRaw = Record<string, unknown>;

/** 迁移前 classifyProviderError 语义保持：AIError → 旧 errorClass/status；DB 错误原样分类。 */
function mapOutcomeError(err: unknown): { errorClass: string; status: number; errorCode: ErrorCode; recordFailed: boolean } | null {
  if (err instanceof AIError) {
    switch (err.code) {
      case "AI_TIMEOUT":
        return { errorClass: "provider_timeout", status: 504, errorCode: "model_error", recordFailed: true };
      case "AI_ABORTED":
        // 本路由仅由自身 AbortSignal.timeout 触发 abort，与迁移前 withAiTimeout 的 timeout 同语义
        return { errorClass: "provider_timeout", status: 504, errorCode: "model_error", recordFailed: true };
      case "AI_PROVIDER_UNREACHABLE":
        return { errorClass: "provider_timeout", status: 504, errorCode: "model_error", recordFailed: true };
      case "AI_AUTH_FAILED":
        return { errorClass: "provider_auth_error", status: 503, errorCode: "model_error", recordFailed: false };
      case "AI_MODEL_NOT_FOUND":
        return { errorClass: "provider_invalid_model", status: 503, errorCode: "model_error", recordFailed: false };
      case "AI_RATE_LIMIT":
        return { errorClass: "provider_rate_limit", status: 429, errorCode: "rate_limited", recordFailed: false };
      case "AI_NOT_CONFIGURED":
        return { errorClass: "provider_config_error", status: 503, errorCode: "model_error", recordFailed: false };
      default:
        return { errorClass: "provider_unknown_error", status: 502, errorCode: "model_error", recordFailed: false };
    }
  }
  if (err instanceof Error) {
    const anyErr = err as { code?: string };
    if (anyErr.code === "P2028") {
      return { errorClass: "attempt_db_timeout", status: 503, errorCode: "database_error", recordFailed: true };
    }
    if (anyErr.code?.startsWith("P2") || anyErr.code?.startsWith("P1")) {
      return { errorClass: "database_error", status: 503, errorCode: "database_error", recordFailed: true };
    }
  }
  return null;
}

function asString(value: unknown, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function truncateText(value: unknown, max = 4000) {
  const text = asString(value);
  return text.length > max ? text.slice(0, max) : text;
}

function normalizeOutcomeAnalysis(raw: OutcomeRaw, outcome: string) {
  const defaultFactors = [
    "可能对岗位核心要求有清晰理解",
    "可能项目经历与岗位匹配度较高",
    "可能表达结构较为清晰有条理",
  ];
  const defaultRejectionReasons = [
    "可能在某些关键问题上回答不够深入",
    "可能缺乏具体数据支撑项目成果",
    "可能在追问环节表现不够稳定",
  ];
  const defaultConcerns = ["面试官可能对项目贡献边界存疑", "面试官可能关注技术深度是否足够"];
  const defaultRiskySnippets = ["部分回答可能过于笼统", "某些表述可能缺乏量化支撑"];
  const defaultNextRoundPrep = [
    "建议准备更具体的项目数据和成果",
    "建议练习针对深挖追问的应对策略",
    "建议复盘本轮暴露的薄弱环节并针对性训练",
  ];
  const defaultOfferChecklist = [
    "确认薪资待遇是否符合预期",
    "评估团队技术栈和发展方向",
    "考虑通勤距离和工作强度",
  ];
  const defaultTrainingPlan = [
    "针对薄弱环节进行专项训练",
    "练习结构化表达和STAR法则",
    "模拟追问场景提升应变能力",
  ];

  const normalized = {
    outcomeSummary: asString(raw.outcomeSummary, `本次面试结果为${outcome}，建议根据结果类型进行针对性复盘和下一步准备。`),
    likelySuccessFactors: asArray<string>(raw.likelySuccessFactors).length >= 3
      ? asArray<string>(raw.likelySuccessFactors)
      : defaultFactors,
    likelyRejectionReasons: asArray<string>(raw.likelyRejectionReasons).length > 0
      ? asArray<string>(raw.likelyRejectionReasons)
      : defaultRejectionReasons,
    interviewerConcerns: asArray<string>(raw.interviewerConcerns).length > 0
      ? asArray<string>(raw.interviewerConcerns)
      : defaultConcerns,
    riskyAnswerSnippets: asArray<string>(raw.riskyAnswerSnippets).length > 0
      ? asArray<string>(raw.riskyAnswerSnippets)
      : defaultRiskySnippets,
    nextRoundPreparation: asArray<string>(raw.nextRoundPreparation).length > 0
      ? asArray<string>(raw.nextRoundPreparation)
      : defaultNextRoundPrep,
    offerDecisionChecklist: asArray<string>(raw.offerDecisionChecklist).length > 0
      ? asArray<string>(raw.offerDecisionChecklist)
      : defaultOfferChecklist,
    salaryNegotiationPrep: asString(raw.salaryNegotiationPrep, "建议提前调研市场薪资水平，准备谈薪策略和底线。"),
    nextTrainingPlan: asArray<string>(raw.nextTrainingPlan).length >= 3
      ? asArray<string>(raw.nextTrainingPlan)
      : defaultTrainingPlan,
    growthUpdate: raw.growthUpdate && typeof raw.growthUpdate === "object" ? (raw.growthUpdate as Record<string, unknown>) : {},
    confidenceNote: asString(raw.confidenceNote, "本分析基于用户主观记录和AI推测，仅供参考，不构成确定性判断。"),
  };

  return OutcomeAnalysisSchema.parse(normalized);
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  let userId = "";
  let requestActionId: string | undefined;
  try {
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    userId = await getRequestUserId(request);

    requestActionId = getRequestActionId(request, "outcome_analysis");
    const existingAttempt = await getStoredAttempt(userId, requestActionId);
    if (existingAttempt?.status === "success") {
      return NextResponse.json(successResponse(existingAttempt.data), { headers: corsHeaders() });
    }
    if (existingAttempt?.status === "failed" && Date.now() - existingAttempt.createdAt < FAILED_ATTEMPT_TTL_MS) {
      return NextResponse.json(errorResponse(existingAttempt.error || "provider_timeout", "model_error"), { status: 504, headers: corsHeaders() });
    }

    const body = await request.json();
    const {
      company,
      role,
      interviewRound,
      interviewTime,
      interviewFormat,
      interviewLanguage,
      outcome,
      questionsAsked,
      answeredWell,
      stuckPoints,
      wasProjectFollowUp,
      wasMotivationFollowUp,
      wasAiCapabilityFollowUp,
      officialFeedback,
      selfRating,
      nextInterviewTime,
      salary,
      city,
      industry,
      teamInfo,
      growthPotential,
      stability,
      workIntensity,
      personalPreference,
    } = body as {
      company: string;
      role: string;
      interviewRound?: string;
      interviewTime?: string;
      interviewFormat?: string;
      interviewLanguage?: string;
      outcome?: string;
      questionsAsked?: string;
      answeredWell?: string;
      stuckPoints?: string;
      wasProjectFollowUp?: boolean;
      wasMotivationFollowUp?: boolean;
      wasAiCapabilityFollowUp?: boolean;
      officialFeedback?: string;
      selfRating?: number;
      nextInterviewTime?: string;
      salary?: string;
      city?: string;
      industry?: string;
      teamInfo?: string;
      growthPotential?: string;
      stability?: string;
      workIntensity?: string;
      personalPreference?: string;
    };

    if (!company || !role || !outcome) {
      return NextResponse.json(errorResponse("missing_fields", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const outcomeValue = asString(outcome);
    const safeCompany = truncateText(company, 120);
    const safeRole = truncateText(role, 120);
    const safeQuestionsAsked = truncateText(questionsAsked);
    const safeAnsweredWell = truncateText(answeredWell);
    const safeStuckPoints = truncateText(stuckPoints);
    const safeUserFeedback = truncateText(officialFeedback, 2000);

    const [companyStyle, rolePackByLabel, topConcerns] = await Promise.all([
      prisma.companyInterviewProfile.findFirst({
        where: { companyName: { contains: safeCompany }, status: "published", visible: true },
      }),
      prisma.roleExpressionPack.findFirst({
        where: { visible: true, labelZh: { contains: safeRole } },
      }),
      prisma.interviewerConcern.findMany({
        where: { visible: true },
        take: 5,
      }),
    ]);
    const rolePack = rolePackByLabel || await prisma.roleExpressionPack.findFirst({
      where: { visible: true, roleKey: safeRole },
    });

    let enhancedContext = "";
    if (companyStyle) {
      enhancedContext += `\n\n【该公司面试风格参考】\n面试风格：${companyStyle.interviewStyle}\n常见题型：${companyStyle.questionTypes}\n关注点：${companyStyle.focusPoints}\n常见失败点：${companyStyle.typicalFailures}\n来源：${companyStyle.source}，可信度：${companyStyle.credibility}`;
    }
    if (rolePack) {
      enhancedContext += `\n\n【该岗位能力模型参考】\n能力模型：${rolePack.capabilityModel}\nJD关键词：${rolePack.jdKeywords}\n常见题型：${rolePack.questionTypes}\n常见失败点：${rolePack.typicalFailures}`;
    }
    if (topConcerns.length > 0) {
      enhancedContext += `\n\n【常见面试官疑虑参考】\n${topConcerns.map((c, i) => `${i + 1}. ${c.labelZh}：${c.description}`).join("\n")}`;
    }
    enhancedContext = truncateText(enhancedContext, 1000);

    // 用户记录的面试数据全部进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<string>({
      taskType: "outcome_analysis",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: OUTCOME_ANALYSIS_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请基于以下面试记录做复盘推测，严格按系统提示的 JSON 结构输出。",
            data: [
              {
                label: "interview_context",
                content: `公司：${safeCompany}
岗位：${safeRole}
面试轮次：${truncateText(interviewRound, 80) || "未提供"}
面试时间：${truncateText(interviewTime, 80) || "未提供"}
面试形式：${truncateText(interviewFormat, 80) || "未提供"}
面试语言：${interviewLanguage || "zh"}
面试结果：${outcomeValue}
是否有项目追问：${wasProjectFollowUp ? "是" : "否"}
是否有动机追问：${wasMotivationFollowUp ? "是" : "否"}
是否有AI能力追问：${wasAiCapabilityFollowUp ? "是" : "否"}`,
              },
              { label: "questions_asked", content: safeQuestionsAsked || "未提供" },
              { label: "answered_well", content: safeAnsweredWell || "未提供" },
              { label: "stuck_points", content: safeStuckPoints || "未提供" },
              { label: "user_feedback", content: safeUserFeedback || "未提供" },
              {
                label: "offer_context",
                content: `自评分数：${selfRating || 0}
下一轮面试时间：${truncateText(nextInterviewTime, 80) || "未提供"}
薪资：${truncateText(salary, 500) || "未提供"}
城市：${truncateText(city, 120) || "未提供"}
行业：${truncateText(industry, 120) || "未提供"}
团队信息：${truncateText(teamInfo, 1000) || "未提供"}
成长空间：${truncateText(growthPotential, 1000) || "未提供"}
稳定性：${truncateText(stability, 1000) || "未提供"}
工作强度：${truncateText(workIntensity, 1000) || "未提供"}
个人偏好：${truncateText(personalPreference, 1000) || "未提供"}`,
              },
              ...(enhancedContext ? [{ label: "reference_context", content: enhancedContext }] : []),
            ],
          }),
        },
      ],
      signal: AbortSignal.timeout(36_000),
    });

    const content = completion.data;
    const parsedRaw = safeParseJSON(content);

    if (!parsedRaw || typeof parsedRaw !== "object") {
      console.error("[outcomes] provider_invalid_json", { rawLength: content.length, rawPreview: content.slice(0, 300), rawTail: content.slice(-100) });
      await recordRequestAttempt(userId, "outcome_analysis", requestActionId, "failed", { error: "provider_invalid_json" });
      return NextResponse.json(errorResponse("provider_invalid_json", "model_error"), { status: 422, headers: corsHeaders() });
    }

    const parsed = normalizeOutcomeAnalysis(parsedRaw as OutcomeRaw, outcomeValue);

    const isFree = false;

    let isPreview = false;
    if (isFree) {
      isPreview = true;
      parsed.likelySuccessFactors = parsed.likelySuccessFactors.slice(0, 2);
      parsed.likelyRejectionReasons = parsed.likelyRejectionReasons.slice(0, 1);
      parsed.interviewerConcerns = parsed.interviewerConcerns.slice(0, 1);
      parsed.riskyAnswerSnippets = parsed.riskyAnswerSnippets.slice(0, 1);
      parsed.nextRoundPreparation = parsed.nextRoundPreparation.slice(0, 1);
      parsed.offerDecisionChecklist = [];
      parsed.salaryNegotiationPrep = "";
      parsed.nextTrainingPlan = parsed.nextTrainingPlan.slice(0, 2);
      parsed.growthUpdate = {};
    }

    const record = await prisma.interviewOutcome.create({
      data: {
        company: safeCompany,
        role: safeRole,
        interviewRound: truncateText(interviewRound, 80),
        interviewTime: truncateText(interviewTime, 80),
        interviewFormat: truncateText(interviewFormat, 80),
        interviewLanguage: interviewLanguage || "zh",
        outcome: outcomeValue,
        questionsAsked: safeQuestionsAsked,
        answeredWell: safeAnsweredWell,
        stuckPoints: safeStuckPoints,
        wasProjectFollowUp: wasProjectFollowUp || false,
        wasMotivationFollowUp: wasMotivationFollowUp || false,
        wasAiCapabilityFollowUp: wasAiCapabilityFollowUp || false,
        officialFeedback: safeUserFeedback,
        selfRating: selfRating || 0,
        nextInterviewTime: truncateText(nextInterviewTime, 80),
        salary: truncateText(salary, 500),
        city: truncateText(city, 120),
        industry: truncateText(industry, 120),
        teamInfo: truncateText(teamInfo, 1000),
        growthPotential: truncateText(growthPotential, 1000),
        stability: truncateText(stability, 1000),
        workIntensity: truncateText(workIntensity, 1000),
        personalPreference: truncateText(personalPreference, 1000),
        outcomeSummary: parsed.outcomeSummary,
        likelySuccessFactors: JSON.stringify(parsed.likelySuccessFactors),
        likelyRejectionReasons: JSON.stringify(parsed.likelyRejectionReasons),
        interviewerConcerns: JSON.stringify(parsed.interviewerConcerns),
        riskyAnswerSnippets: JSON.stringify(parsed.riskyAnswerSnippets),
        nextRoundPreparation: JSON.stringify(parsed.nextRoundPreparation),
        offerDecisionChecklist: JSON.stringify(parsed.offerDecisionChecklist),
        salaryNegotiationPrep: parsed.salaryNegotiationPrep,
        nextTrainingPlan: JSON.stringify(parsed.nextTrainingPlan),
        growthUpdate: JSON.stringify(parsed.growthUpdate),
        confidenceNote: parsed.confidenceNote,
        isPreview,
        userId,
      },
    });

    const history = await prisma.historyRecord.create({
      data: {
        type: "outcomes",
        title: `面试复盘 - ${safeCompany} ${safeRole} (${outcomeValue})`,
        summary: String(parsed.outcomeSummary || "").slice(0, 200),
        score: selfRating || 0,
        detail: JSON.stringify(parsed),
        userId,
      },
    }).catch((err) => { console.error("Outcomes historyRecord create failed:", err); return null; });
    if (history) void captureHistoryReport(userId, history.id);

    const rawNextTrainingPlan = Array.isArray(parsed.nextTrainingPlan) ? parsed.nextTrainingPlan : [];
    const nextTrainingPlan = rawNextTrainingPlan.map((item: unknown) => {
      if (typeof item === "string") return { task: item, type: "general" };
      if (typeof item === "object" && item !== null) return item as { task: string; type?: string };
      return { task: String(item), type: "general" };
    });
    await generateTrainingTasksFromOutcome(userId, record.id, {
      nextTrainingPlan,
      outcome: outcomeValue,
      interviewerConcerns: parsed.interviewerConcerns,
      likelyRejectionReasons: parsed.likelyRejectionReasons,
      stuckPoints: safeStuckPoints || undefined,
      selfRating: selfRating || undefined,
    });

    const generatedTrainingTasks = await prisma.trainingPlan.findMany({
      where: { sourceId: record.id, sourceType: "interview_outcome", userId },
      select: { id: true, title: true, taskType: true, weaknessDimension: true, priority: true, status: true },
    });

    const responseData = {
        ...parsed,
        recordId: record.id,
        isPreview,
        generatedTrainingTasks,
        providerMeta: {
          providerId: completion.meta.providerId,
          model: completion.meta.model,
          modelTier: completion.meta.modelTier,
          isFallback: completion.meta.fallbackUsed,
          routeReason: `${completion.meta.modelTier}_for_outcome_analysis`,
        },
      };
    await recordRequestAttempt(userId, "outcome_analysis", requestActionId, "success", { data: responseData });

    return NextResponse.json(
      successResponse(responseData),
      { headers: corsHeaders() }
    );
  } catch (err) {
    console.error("Outcome analysis error:", err);
    if (err instanceof Error && err.message === "unauthorized") {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    const classified = mapOutcomeError(err) ?? { errorClass: "provider_unknown_error", status: 502, errorCode: "model_error", recordFailed: false };
    if (classified.recordFailed && userId) {
      await recordRequestAttempt(userId, "outcome_analysis", requestActionId, "failed", { error: classified.errorClass });
    }
    return NextResponse.json(errorResponse(classified.errorClass, classified.errorCode), { status: classified.status, headers: corsHeaders() });
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    const stats = searchParams.get("stats");
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    if (id) {
      const outcome = await prisma.interviewOutcome.findFirst({
        where: { id, userId },
      });
      if (!outcome) {
        return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse(outcome), { headers: corsHeaders() });
    }

    if (stats === "true") {
      const outcomes = await prisma.interviewOutcome.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
      });

      const totalInterviews = outcomes.length;
      const pendingCount = outcomes.filter(o => o.outcome === "pending").length;
      const nextRoundCount = outcomes.filter(o => o.outcome === "next_round").length;
      const offerCount = outcomes.filter(o => o.outcome === "offer").length;
      const rejectedCount = outcomes.filter(o => o.outcome === "rejected").length;
      const noResponseCount = outcomes.filter(o => o.outcome === "no_response").length;
      const withdrawnCount = outcomes.filter(o => o.outcome === "withdrawn").length;

      const rejectionReasonsMap: Record<string, number> = {};
      for (const o of outcomes) {
        if (o.outcome === "rejected" && o.likelyRejectionReasons) {
          try {
            const reasons = JSON.parse(o.likelyRejectionReasons) as string[];
            for (const r of reasons) {
              rejectionReasonsMap[r] = (rejectionReasonsMap[r] || 0) + 1;
            }
          } catch {}
        }
      }
      const topRejectionReasons = Object.entries(rejectionReasonsMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([reason]) => reason);

      const trainingMap: Record<string, number> = {};
      for (const o of outcomes) {
        if (o.nextTrainingPlan) {
          try {
            const plans = JSON.parse(o.nextTrainingPlan) as string[];
            for (const p of plans) {
              trainingMap[p] = (trainingMap[p] || 0) + 1;
            }
          } catch {}
        }
      }
      const topTrainingEntry = Object.entries(trainingMap).sort((a, b) => b[1] - a[1])[0];
      const topTrainingDirection = topTrainingEntry ? topTrainingEntry[0] : "";

      const recentOutcomes = outcomes.slice(0, 10).map(o => ({
        id: o.id,
        company: o.company,
        role: o.role,
        outcome: o.outcome,
        interviewRound: o.interviewRound,
        createdAt: o.createdAt.toISOString(),
      }));

      const jobSearchStats = {
        totalInterviews,
        pendingCount,
        nextRoundCount,
        offerCount,
        rejectedCount,
        noResponseCount,
        withdrawnCount,
        topRejectionReasons,
        topTrainingDirection,
        recentOutcomes,
      };

      return NextResponse.json(successResponse(jobSearchStats), { headers: corsHeaders() });
    }

    const outcomes = await prisma.interviewOutcome.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    return NextResponse.json(successResponse(outcomes), { headers: corsHeaders() });
  } catch (err) {
    console.error("Outcome GET error:", err);
    if (err instanceof Error && err.message === "unauthorized") {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    const { searchParams } = new URL(request.url);
    let id = searchParams.get("id") || "";
    if (!id) {
      try {
        const body = await request.json();
        id = (body as { id?: string }).id || "";
      } catch {}
    }
    if (!id) {
      return NextResponse.json(errorResponse("missing_id", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const existing = await prisma.interviewOutcome.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }

    await prisma.interviewOutcome.delete({ where: { id } });
    return NextResponse.json(successResponse({ deleted: true }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Outcome DELETE error:", err);
    if (err instanceof Error && err.message === "unauthorized") {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
