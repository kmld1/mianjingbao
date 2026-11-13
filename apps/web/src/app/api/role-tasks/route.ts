import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { ROLE_TASK_SYSTEM_PROMPT, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import { getRequestUserId } from "@/lib/server/auth-service";
import { prisma } from "@/lib/prisma";
import { RoleTaskResultSchema, type RoleTaskResultData } from "@/lib/schemas";
import { ensureRoleTaskSeeds } from "@/lib/server/role-task-seeds";
import { assertGlobalAiEnabled } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromRoleTask } from "@/lib/server/training-task-service";

export const maxDuration = 60;

type RawResult = Record<string, unknown>;

function asString(value: unknown, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function asNumber(value: unknown, fallback = 0) {
  return typeof value === "number" && !isNaN(value) ? value : fallback;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function asObject(value: unknown): RawResult {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RawResult) : {};
}

function normalizeScoreDimension(raw: unknown) {
  const obj = asObject(raw);
  return {
    score: asNumber(obj.score, 50),
    evidence: asString(obj.evidence, "需要补充更多具体事实后再判断。"),
    deduction: asString(obj.deduction, "目前依据不足，可能影响面试官判断。"),
    improvement: asString(obj.improvement, "建议补充可验证数据、具体行动和复盘结论。"),
  };
}

function normalizeResult(raw: RawResult) {
  const scores = asObject(raw.scores);
  const evidenceCard = asObject(raw.evidenceCard);

  const normalized = {
    scores: {
      problemUnderstanding: normalizeScoreDimension(scores.problemUnderstanding),
      structuredThinking: normalizeScoreDimension(scores.structuredThinking),
      roleExpertise: normalizeScoreDimension(scores.roleExpertise),
      dataAwareness: normalizeScoreDimension(scores.dataAwareness),
      riskAwareness: normalizeScoreDimension(scores.riskAwareness),
      communication: normalizeScoreDimension(scores.communication),
      aiCollaboration: normalizeScoreDimension(scores.aiCollaboration),
    },
    totalScore: asNumber(raw.totalScore, 50),
    biggestConcern: asString(raw.biggestConcern, "面试官可能担心回答证据不足，需要补充事实和数据。"),
    concernSource: asString(raw.concernSource, "基于用户回答与岗位任务评分维度映射"),
    riskySnippets: asArray<string>(raw.riskySnippets).slice(0, 5),
    correctionAdvice: asString(raw.correctionAdvice, "建议补充具体背景、个人行动、结果数据和复盘结论，再进入下一轮模拟。"),
    evidenceCard: {
      role: asString(evidenceCard.role, "需要补充岗位信息"),
      scenario: asString(evidenceCard.scenario, "需要补充任务场景"),
      highlights: asArray<string>(evidenceCard.highlights),
      starStory: asString(evidenceCard.starStory, "证据不足，暂不生成完整STAR故事；请补充事实、动作和结果数据。"),
      missingEvidence: asArray<string>(evidenceCard.missingEvidence).length ? asArray<string>(evidenceCard.missingEvidence) : ["需要补充可验证数据", "需要补充个人贡献边界"],
      resumeLine: asString(evidenceCard.resumeLine, "证据不足，暂不建议写入简历。"),
      reverseQuestionPrep: asString(evidenceCard.reverseQuestionPrep, "建议准备面试官对数据来源、个人贡献和结果可信度的追问。"),
      nextTrainingAdvice: asString(evidenceCard.nextTrainingAdvice, "先补充证据，再进行同岗位模拟面试。"),
    },
    improvementPlan: asArray<string>(raw.improvementPlan).length ? asArray<string>(raw.improvementPlan) : ["补充任务背景和约束", "补充个人行动和结果证据", "重新模拟一次追问"],
    nextTrainingTasks: asArray<string>(raw.nextTrainingTasks).length ? asArray<string>(raw.nextTrainingTasks) : ["完成同岗位追问训练", "整理一版STAR故事"],
    confidenceNote: asString(raw.confidenceNote, "本评估基于用户输入和训练任务生成，仅供练习参考；证据不足处需要补充事实。"),
  };

  return RoleTaskResultSchema.parse(normalized);
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const roleKey = searchParams.get("roleKey");
    const id = searchParams.get("id");
    await ensureRoleTaskSeeds();

    if (id) {
      const task = await prisma.roleTask.findFirst({
        where: { id, visible: true, status: "published" },
      });
      if (!task) {
        return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse(task), { headers: corsHeaders() });
    }

    if (!roleKey) {
      const tasks = await prisma.roleTask.findMany({
        where: { visible: true, status: "published" },
        orderBy: [{ roleKey: "asc" }, { createdAt: "desc" }],
      });
      return NextResponse.json(successResponse(tasks), { headers: corsHeaders() });
    }

    const tasks = await prisma.roleTask.findMany({
      where: { roleKey, visible: true, status: "published" },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(successResponse(tasks), { headers: corsHeaders() });
  } catch (err) {
    console.error("Role tasks GET error:", err);
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  try {
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;


    const body = await request.json();
    const { roleTaskId, taskId, userAnswer, answer, prepMode, followUpAnswers } = body as {
      roleTaskId: string;
      taskId?: string;
      userAnswer: string;
      answer?: string;
      prepMode?: string;
      followUpAnswers?: string[];
    };
    const resolvedTaskId = roleTaskId || taskId || "";
    const resolvedAnswer = userAnswer || answer || "";

    if (!resolvedTaskId || !resolvedAnswer) {
      return NextResponse.json(errorResponse("missing_fields", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const task = await prisma.roleTask.findFirst({
      where: { id: resolvedTaskId, visible: true, status: "published" },
    });
    if (!task) {
      return NextResponse.json(errorResponse("task_not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }

    const [rolePack, topConcerns] = await Promise.all([
      prisma.roleExpressionPack.findFirst({
        where: { visible: true, roleKey: task.roleKey },
      }),
      prisma.interviewerConcern.findMany({
        where: { visible: true },
        take: 5,
      }),
    ]);

    let enhancedContext = "";
    if (rolePack) {
      enhancedContext += `\n\n【该岗位能力模型参考】\n能力模型：${rolePack.capabilityModel}\nJD关键词：${rolePack.jdKeywords}\n常见题型：${rolePack.questionTypes}\n常见失败点：${rolePack.typicalFailures}`;
    }
    if (topConcerns.length > 0) {
      enhancedContext += `\n\n【常见面试官疑虑参考】\n${topConcerns.map((c, i) => `${i + 1}. ${c.labelZh}：${c.description}`).join("\n")}`;
    }

    // 岗位任务内容/用户回答/追问回答/参考上下文（untrusted）全部进 data block；system 只放角色/规则/输出协议
    const completion = await runAI<RoleTaskResultData>({
      taskType: "role_task",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: ROLE_TASK_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请基于以下岗位任务与用户回答评估表现，严格按系统提示的 JSON 结构输出。",
            data: [
              {
                label: "role_task",
                content: `岗位：${task.roleKey}
任务类型：${task.taskType}
任务标题：${task.titleZh}
场景：${task.scenarioZh}
业务目标：${task.businessGoalZh}
已知信息：${task.knownInfoZh}
约束条件：${task.constraintsZh}
输出要求：${task.outputReqZh}
评分维度：${task.scoreDimensions}
难度：${task.difficulty}`,
              },
              { label: "user_answer", content: resolvedAnswer },
              ...(followUpAnswers && followUpAnswers.length > 0
                ? [{ label: "follow_up_answers", content: followUpAnswers.map((a, i) => `追问${i + 1}：${a}`).join("\n") }]
                : []),
              ...(enhancedContext
                ? [{ label: "reference_context", content: `准备模式：${prepMode || "standard"}${enhancedContext}` }]
                : [{ label: "reference_context", content: `准备模式：${prepMode || "standard"}` }]),
            ],
          }),
        },
      ],
      schema: RoleTaskResultSchema,
      maxRepairRounds: 2,
      signal: AbortSignal.timeout(30_000),
    });

    // schema 管道已校验，normalizeResult 兜底默认值语义保持
    const parsed = normalizeResult(completion.data as RawResult);

    const user = await prisma.user.findUnique({ where: { id: userId } });
    const isFree = !user?.membershipTier || user.membershipTier === "free";

    let isPreview = false;
    if (isFree) {
      isPreview = true;
      parsed.scores = {
        problemUnderstanding: { score: parsed.scores.problemUnderstanding.score, evidence: "", deduction: "", improvement: "" },
        structuredThinking: { score: parsed.scores.structuredThinking.score, evidence: "", deduction: "", improvement: "" },
        roleExpertise: { score: parsed.scores.roleExpertise.score, evidence: "", deduction: "", improvement: "" },
        dataAwareness: { score: parsed.scores.dataAwareness.score, evidence: "", deduction: "", improvement: "" },
        riskAwareness: { score: parsed.scores.riskAwareness.score, evidence: "", deduction: "", improvement: "" },
        communication: { score: parsed.scores.communication.score, evidence: "", deduction: "", improvement: "" },
        aiCollaboration: { score: parsed.scores.aiCollaboration.score, evidence: "", deduction: "", improvement: "" },
      };
      parsed.evidenceCard = {
        role: parsed.evidenceCard.role,
        scenario: parsed.evidenceCard.scenario,
        highlights: [],
        starStory: "",
        missingEvidence: [],
        resumeLine: "",
        reverseQuestionPrep: "",
        nextTrainingAdvice: "",
      };
      parsed.improvementPlan = [];
      parsed.nextTrainingTasks = [];
    }

    const record = await prisma.roleTaskResult.create({
      data: {
        roleTaskId: resolvedTaskId,
        roleKey: task.roleKey,
        taskType: task.taskType,
        userAnswer: resolvedAnswer.length > 4000 ? `${resolvedAnswer.slice(0, 4000)}...` : resolvedAnswer,
        followUpAnswers: JSON.stringify(followUpAnswers || []),
        prepMode: prepMode || "standard",
        scores: JSON.stringify(parsed.scores),
        totalScore: parsed.totalScore,
        biggestConcern: parsed.biggestConcern,
        concernSource: parsed.concernSource,
        riskySnippets: JSON.stringify(parsed.riskySnippets),
        correctionAdvice: parsed.correctionAdvice,
        evidenceCard: JSON.stringify(parsed.evidenceCard),
        improvementPlan: JSON.stringify(parsed.improvementPlan),
        nextTrainingTasks: JSON.stringify(parsed.nextTrainingTasks),
        confidenceNote: parsed.confidenceNote,
        isPreview,
        userId,
      },
    });


    await generateTrainingTasksFromRoleTask(userId, record.id, {
      roleKey: task.roleKey,
      totalScore: parsed.totalScore,
      biggestConcern: parsed.biggestConcern,
      improvementPlan: parsed.improvementPlan,
      nextTrainingTasks: parsed.nextTrainingTasks,
      correctionAdvice: parsed.correctionAdvice,
      scores: parsed.scores,
      evidenceCard: parsed.evidenceCard,
    });

    const generatedTrainingTasks = await prisma.trainingPlan.findMany({
      where: { sourceId: record.id, sourceType: "role_task", userId },
      select: { id: true, title: true, taskType: true, weaknessDimension: true, priority: true, status: true },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(
      successResponse({
        ...parsed,
        recordId: record.id,
        isPreview,
        generatedTrainingTasks,
        providerMeta: {
          providerId: completion.meta.providerId,
          model: completion.meta.model,
          modelTier: completion.meta.modelTier,
          isFallback: completion.meta.fallbackUsed,
          routeReason: `${completion.meta.modelTier}_for_role_task`,
        },
      }),
      { headers: corsHeaders() }
    );
  } catch (err) {
    console.error("Role task POST error:", err);
    if (err instanceof AIError) {
      // 迁移前语义保持：未配置 → 503 apiKeyMissing；超时（含 AbortSignal.timeout）→ 504 timeout；解析失败 → 422 parse_failed
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      if (err.code === "AI_TIMEOUT" || err.code === "AI_ABORTED") {
        return NextResponse.json(errorResponse("timeout", "model_error"), { status: 504, headers: corsHeaders() });
      }
      if (err.code === "AI_OUTPUT_INVALID") {
        return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    if (err instanceof Error && err.message === "unauthorized") {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
