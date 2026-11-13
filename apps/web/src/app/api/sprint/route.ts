import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { successResponse, errorResponse, type ErrorCode } from "@/lib/api-contract";
import { SPRINT_PLAN_SYSTEM_PROMPT, buildDataUserMessage, AIError } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getRequestActionId, getStoredAttempt, recordRequestAttempt } from "@/lib/server/request-attempt-service";
import { assertGlobalAiEnabled } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromSprint } from "@/lib/server/training-task-service";
import { prisma } from "@/lib/prisma";
import { safeParseJSON } from "@/lib/json-parser";
import { SprintPlanSchema } from "@/lib/schemas";
import { captureHistoryReport } from "@/lib/server/report-service";

export const maxDuration = 60;
export const runtime = "nodejs";
const FAILED_ATTEMPT_TTL_MS = 10 * 60 * 1000;

type SprintRaw = Record<string, unknown>;

/** 迁移前 classifyProviderError 语义保持：AIError → 旧 errorClass/status；DB 错误原样分类。 */
function mapSprintError(err: unknown): { errorClass: string; status: number; errorCode: ErrorCode; recordFailed: boolean } | null {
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

function truncatePrivateText(value: string, max = 2000) {
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function normalizeSprintPlan(raw: SprintRaw, company: string, role: string) {
  const questions = asArray<SprintRaw>(raw.mustPracticeQuestions);
  const risks = asArray<SprintRaw>(raw.projectRiskPoints);
  const reverseRaw = raw.reverseQuestions;
  const reverseQuestions = Array.isArray(reverseRaw)
    ? asArray<SprintRaw>(reverseRaw)
    : reverseRaw && typeof reverseRaw === "object"
      ? [
          { question: (reverseRaw as SprintRaw).businessQuestion, category: "business", whyGood: "建议了解业务目标和团队当前重点。" },
          { question: (reverseRaw as SprintRaw).teamQuestion, category: "team", whyGood: "建议了解协作方式和岗位期待。" },
          { question: (reverseRaw as SprintRaw).growthQuestion, category: "growth", whyGood: "建议判断岗位成长空间和评价标准。" },
        ]
      : [];
  const checklistRaw = raw.preInterviewChecklist ?? raw.checklist;
  const checklist = Array.isArray(checklistRaw)
    ? checklistRaw.map((item) => (typeof item === "string" ? { item, category: "prepare", done: false } : item))
    : [];
  const tasksRaw = raw.sprintTrainingTasks ?? raw.trainingTasks;
  const selfIntroduction = raw.selfIntroduction && typeof raw.selfIntroduction === "object" ? (raw.selfIntroduction as SprintRaw) : {};

  const fallbackQuestion = (_index: number) => ({
    question: `请结合${company}${role}岗位要求，讲一个最能证明匹配度的项目经历。`,
    whyPriority: "这类问题能同时考察岗位理解、项目证据和表达结构，适合面试前优先练习。",
    interviewerFocus: "面试官可能关注你是否理解岗位要求，以及项目贡献是否可验证。",
    commonMistakes: "只描述过程、不说明结果，或者缺少数据和个人贡献边界。",
    answerStructure: "建议按背景、任务、行动、结果、复盘五段组织，并提前准备追问证据。",
    followUpQuestions: ["这个项目里你最关键的个人贡献是什么？"],
    mockInterviewTopic: `${role}项目经历追问`,
  });

  const fallbackRisk = (index: number) => ({
    riskPoint: `第${index + 1}个需要提前补证据的项目表达风险点。`,
    likelyFollowUp: "面试官可能继续追问项目指标、个人贡献、取舍判断和复盘沉淀。",
    easyToFail: "容易停留在概念描述，缺少可验证结果和具体行动。",
    suggestedEvidence: "建议补充关键指标、决策依据、协作对象和最终影响。",
    starStructure: "按情境、任务、行动、结果组织，再补充反思和下次优化。",
  });

  const normalized = {
    sprintSummary: asString(raw.sprintSummary, `建议围绕${company}${role}岗位，在面试前优先练习岗位匹配、项目证据、追问风险和反问问题。`),
    mustPracticeQuestions: Array.from({ length: 5 }, (_, index) => {
      const item = questions[index] || {};
      return {
        question: asString(item.question, fallbackQuestion(index).question),
        whyPriority: asString(item.whyPriority, fallbackQuestion(index).whyPriority),
        interviewerFocus: asString(item.interviewerFocus, fallbackQuestion(index).interviewerFocus),
        commonMistakes: asString(item.commonMistakes, fallbackQuestion(index).commonMistakes),
        answerStructure: asString(item.answerStructure, fallbackQuestion(index).answerStructure),
        followUpQuestions: asArray<string>(item.followUpQuestions).filter(Boolean).slice(0, 3),
        mockInterviewTopic: asString(item.mockInterviewTopic, fallbackQuestion(index).mockInterviewTopic),
      };
    }),
    projectRiskPoints: Array.from({ length: 3 }, (_, index) => {
      const item = risks[index] || {};
      return {
        riskPoint: asString(item.riskPoint, fallbackRisk(index).riskPoint),
        likelyFollowUp: asString(item.likelyFollowUp, fallbackRisk(index).likelyFollowUp),
        easyToFail: asString(item.easyToFail, fallbackRisk(index).easyToFail),
        suggestedEvidence: asString(item.suggestedEvidence, fallbackRisk(index).suggestedEvidence),
        starStructure: asString(item.starStructure, fallbackRisk(index).starStructure),
      };
    }),
    selfIntroduction: {
      zhVersion: asString(selfIntroduction.zhVersion ?? selfIntroduction.zh, `我正在面试[公司名]的[岗位]，过往经历中最相关的是[项目名]。我会重点说明目标、行动、结果和对岗位的匹配价值。`),
      enVersion: asString(selfIntroduction.enVersion ?? selfIntroduction.en, ""),
      structureNote: asString(selfIntroduction.structureNote, "建议控制在一分钟内，先讲岗位匹配，再讲关键项目证据，最后落到动机。"),
      commonIssues: asArray<string>(selfIntroduction.commonIssues).filter(Boolean).slice(0, 5),
    },
    reverseQuestions: Array.from({ length: 3 }, (_, index) => {
      const item = reverseQuestions[index] || {};
      const categories = ["business", "team", "growth"];
      const defaults = [
        "这个岗位未来三个月最希望解决的关键问题是什么？",
        "团队通常如何评价这个岗位在项目中的产出质量？",
        "如果我加入，前期最需要补齐或适应的能力是什么？",
      ];
      return {
        question: asString(item.question, defaults[index]),
        category: asString(item.category, categories[index]),
        whyGood: asString(item.whyGood, "这个问题能帮助候选人理解岗位真实期待，并展示准备深度。"),
      };
    }),
    preInterviewChecklist: Array.from({ length: Math.max(6, checklist.length) }, (_, index) => {
      const item = (checklist[index] || {}) as SprintRaw;
      const defaults = ["确认岗位关键词", "准备一分钟自我介绍", "复盘核心项目证据", "列出三类追问", "准备反问问题", "检查设备和环境"];
      return {
        item: asString(item.item, defaults[index] || "补充一项面试前检查事项"),
        category: asString(item.category, "prepare"),
        done: false,
      };
    }),
    pressureFollowUps: Array.from({ length: 3 }, (_, index) => {
      const item = asArray<SprintRaw>(raw.pressureFollowUps)[index] || {};
      return {
        question: asString(item.question, "如果这个项目结果不理想，你认为主要责任在哪里？"),
        purpose: asString(item.purpose, "观察候选人面对质疑时是否能稳定复盘并说明取舍。"),
        strategy: asString(item.strategy, "先承认风险，再说明当时约束、补救动作和后续改进。"),
      };
    }),
    sprintTrainingTasks: Array.from({ length: Math.max(5, asArray<SprintRaw>(tasksRaw).length) }, (_, index) => {
      const item = asArray<SprintRaw>(tasksRaw)[index] || {};
      return {
        task: asString(item.task, ["练习自我介绍", "复盘核心项目", "模拟岗位追问", "准备反问问题", "检查面试材料"][index] || "完成一项冲刺训练"),
        type: asString(item.type, "practice"),
        estimatedMinutes: typeof item.estimatedMinutes === "number" ? item.estimatedMinutes : 15,
      };
    }),
    estimatedPrepTime: asString(raw.estimatedPrepTime ?? raw.estimatedPreparationTime, "约3-4小时"),
    nextBestAction: asString(raw.nextBestAction, "先从第一道必练题开始，完成一轮口头模拟后再修正项目证据。"),
    confidenceNote: asString(raw.confidenceNote, "本计划基于公开信息、岗位要求和输入材料生成，仅作为训练参考，来源不确定处按未验证处理。"),
  };

  return SprintPlanSchema.parse(normalized);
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
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    requestActionId = getRequestActionId(request, "sprint_plan");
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
      interviewTime,
      interviewRound,
      interviewLanguage,
      resumeSnippet,
      jdSnippet,
      biggestWorry,
      needPressure,
      needCompanyTraining,
    } = body as {
      company: string;
      role: string;
      interviewTime?: string;
      interviewRound?: string;
      interviewLanguage?: string;
      resumeSnippet?: string;
      jdSnippet?: string;
      biggestWorry?: string;
      needPressure?: boolean;
      needCompanyTraining?: boolean;
    };

    if (!company || !role || !interviewTime || !resumeSnippet || !jdSnippet) {
      return NextResponse.json(errorResponse("missing_fields", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const [companyStyle, rolePackByLabel, topConcerns] = await Promise.all([
      prisma.companyInterviewProfile.findFirst({
        where: { companyName: { contains: company }, status: "published", visible: true },
      }),
      prisma.roleExpressionPack.findFirst({
        where: { visible: true, labelZh: { contains: role } },
      }),
      prisma.interviewerConcern.findMany({
        where: { visible: true },
        take: 5,
      }),
    ]);
    const rolePack = rolePackByLabel || await prisma.roleExpressionPack.findFirst({
      where: { visible: true, roleKey: role },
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
    enhancedContext = truncatePrivateText(enhancedContext, 1000);

    const safeCompany = truncatePrivateText(company, 120);
    const safeRole = truncatePrivateText(role, 120);
    // 公司/简历/JD 等用户数据全部进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<string>({
      taskType: "sprint_plan",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: SPRINT_PLAN_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请基于以下公司/岗位/简历/JD 信息生成冲刺训练计划，严格按系统提示的 JSON 结构输出。",
            data: [
              {
                label: "interview_context",
                content: `公司：${safeCompany}
岗位：${safeRole}
${interviewTime ? `面试时间：${truncatePrivateText(interviewTime, 80)}` : ""}
${interviewRound ? `面试轮次：${truncatePrivateText(interviewRound, 80)}` : ""}
${interviewLanguage ? `面试语言：${truncatePrivateText(interviewLanguage, 40)}` : ""}
${biggestWorry ? `最担心的问题：${truncatePrivateText(biggestWorry, 300)}` : ""}
${needPressure ? `需要压力面试训练` : ""}
${needCompanyTraining ? `需要公司专项训练` : ""}`,
              },
              ...(resumeSnippet ? [{ label: "resume_snippet", content: truncatePrivateText(resumeSnippet, 1000) }] : []),
              ...(jdSnippet ? [{ label: "jd_snippet", content: truncatePrivateText(jdSnippet, 1000) }] : []),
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
      console.error("[sprint] provider_invalid_json", { rawLength: content.length, rawPreview: content.slice(0, 300), rawTail: content.slice(-100) });
      await recordRequestAttempt(userId, "sprint_plan", requestActionId, "failed", { error: "provider_invalid_json" });
      return NextResponse.json(errorResponse("provider_invalid_json", "model_error"), { status: 422, headers: corsHeaders() });
    }
    const parsed = normalizeSprintPlan(parsedRaw as SprintRaw, company, role);

    const user = await prisma.user.findUnique({ where: { id: userId } });
    const isFree = !user?.membershipTier || user.membershipTier === "free";

    let companyStyleRef = "";
    let concernRef = "";
    let rolePackRef = "";
    let sourceCredibility = "unverified";

    if (companyStyle) {
      companyStyleRef = companyStyle.id;
      sourceCredibility = companyStyle.credibility || "unverified";
    }
    if (rolePack) {
      rolePackRef = rolePack.id;
    }
    if (topConcerns.length > 0) {
      concernRef = topConcerns.map((c) => c.concernKey).join(",");
    }

    let isPreview = false;
    if (isFree) {
      isPreview = true;
      parsed.mustPracticeQuestions = parsed.mustPracticeQuestions.slice(0, 2);
      parsed.projectRiskPoints = parsed.projectRiskPoints.slice(0, 1);
      parsed.selfIntroduction = { zhVersion: "", enVersion: "", structureNote: "", commonIssues: [] };
      parsed.reverseQuestions = [];
      parsed.preInterviewChecklist = parsed.preInterviewChecklist.slice(0, 3);
      parsed.pressureFollowUps = [];
      parsed.sprintTrainingTasks = parsed.sprintTrainingTasks.slice(0, 2);
    }

    const record = await prisma.sprintPlan.create({
      data: {
        company,
        role,
        interviewTime: interviewTime || "",
        interviewRound: interviewRound || "",
        interviewLanguage: interviewLanguage || "zh",
        resumeSnippet: resumeSnippet ? truncatePrivateText(resumeSnippet) : "",
        jdSnippet: jdSnippet ? truncatePrivateText(jdSnippet) : "",
        biggestWorry: biggestWorry || "",
        needPressure: needPressure || false,
        needCompanyTraining: needCompanyTraining || false,
        sprintSummary: (parsed.sprintSummary as string) || "",
        mustPracticeQuestions: JSON.stringify(parsed.mustPracticeQuestions || []),
        projectRiskPoints: JSON.stringify(parsed.projectRiskPoints || []),
        selfIntroduction: JSON.stringify(parsed.selfIntroduction || {}),
        reverseQuestions: JSON.stringify(parsed.reverseQuestions || []),
        preInterviewChecklist: JSON.stringify(parsed.preInterviewChecklist || []),
        pressureFollowUps: JSON.stringify(parsed.pressureFollowUps || []),
        sprintTrainingTasks: JSON.stringify(parsed.sprintTrainingTasks || []),
        estimatedPrepTime: (parsed.estimatedPrepTime as string) || "",
        nextBestAction: (parsed.nextBestAction as string) || "",
        confidenceNote: (parsed.confidenceNote as string) || "",
        companyStyleRef,
        concernRef,
        rolePackRef,
        sourceCredibility,
        isPreview,
        userId,
      },
    });

    const history = await prisma.historyRecord.create({
      data: {
        type: "sprint",
        title: `面试冲刺 - ${company} ${role}`,
        summary: String(parsed.sprintSummary || "").slice(0, 200),
        score: 0,
        detail: JSON.stringify(parsed),
        userId,
      },
    }).catch((err) => { console.error("Sprint historyRecord create failed:", err); return null; });
    if (history) void captureHistoryReport(userId, history.id);

    const sprintTrainingTasks = Array.isArray(parsed.sprintTrainingTasks) ? (parsed.sprintTrainingTasks as Array<{ task: string; type: string; estimatedMinutes: number }>) : [];
    const projectRiskPoints = Array.isArray(parsed.projectRiskPoints) ? (parsed.projectRiskPoints as Array<{ riskPoint: string; likelyFollowUp: string }>) : [];
    const pressureFollowUps = Array.isArray(parsed.pressureFollowUps) ? (parsed.pressureFollowUps as Array<{ question: string; purpose: string }>) : [];
    await generateTrainingTasksFromSprint(userId, record.id, {
      sprintTrainingTasks,
      company,
      role,
      projectRiskPoints,
      pressureFollowUps,
    });

    const generatedTrainingTasks = await prisma.trainingPlan.findMany({
      where: { sourceId: record.id, sourceType: "sprint", userId },
      select: { id: true, title: true, taskType: true, weaknessDimension: true, priority: true, status: true },
    });

    const responseData = {
        ...parsed,
        recordId: record.id,
        isPreview,
        companyStyleRef,
        concernRef,
        rolePackRef,
        sourceCredibility,
        generatedTrainingTasks,
        providerMeta: {
          providerId: completion.meta.providerId,
          model: completion.meta.model,
          modelTier: completion.meta.modelTier,
          isFallback: completion.meta.fallbackUsed,
          routeReason: `${completion.meta.modelTier}_for_sprint_plan`,
        },
      };
    await recordRequestAttempt(userId, "sprint_plan", requestActionId, "success", { data: responseData });

    return NextResponse.json(
      successResponse(responseData),
      { headers: corsHeaders() }
    );
  } catch (err) {
    console.error("Sprint plan error:", err);
    if (err instanceof Error && err.message === "unauthorized") {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    const classified = mapSprintError(err) ?? { errorClass: "provider_unknown_error", status: 502, errorCode: "model_error", recordFailed: false };
    if (classified.recordFailed && userId) {
      await recordRequestAttempt(userId, "sprint_plan", requestActionId, "failed", { error: classified.errorClass });
    }
    return NextResponse.json(errorResponse(classified.errorClass, classified.errorCode), { status: classified.status, headers: corsHeaders() });
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    const id = searchParams.get("id");

    if (id) {
      const plan = await prisma.sprintPlan.findFirst({
        where: { id, userId },
      });
      if (!plan) {
        return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse(plan), { headers: corsHeaders() });
    }

    const plans = await prisma.sprintPlan.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 20,
    });

    return NextResponse.json(successResponse(plans), { headers: corsHeaders() });
  } catch (err) {
    console.error("Sprint plan GET error:", err);
    if (err instanceof Error && err.message === "unauthorized") {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
