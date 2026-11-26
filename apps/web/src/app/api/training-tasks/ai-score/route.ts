import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { saveTrainingAttemptScore, generateFollowUpTrainingFromCompletedTask, DeletedTrainingObservationError } from "@/lib/server/training-task-service";
import { AIError, httpStatusFor, TechnicalExplainScoreSchema, ProjectDeepDiveScoreSchema, StarRewriteScoreSchema, GenericTrainingScoreSchema, type ChatMessage } from "@mianjingbao/ai";
import type { ZodType } from "zod";
import { runAI } from "@/lib/server/ai-runtime";
import { getRequestActionId } from "@/lib/server/request-attempt-service";
import { MAX_AI_SCORE_QUESTION_CHARS, MAX_AI_SCORE_ANSWER_CHARS } from "@/lib/server/ai-cost-limits";
import { calculateTrainingScore, getTrainingScoreWeights, getTrainingRubric } from "@/lib/server/training-rubrics";
import enMessages from "@/messages/en.json";
import zhMessages from "@/messages/zh-CN.json";

const SUPPORTED_TASK_TYPES = new Set(["technical_explain", "project_deep_dive", "star_rewrite", "motivation_answer", "pressure_mock", "risk_fix", "next_round_preparation"]);

function fingerprint(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function normalizeAnswerText(text: string) {
  return text.replace(/\r\n?/g, "\n").trim();
}

async function replayTrainingScore(operationId: string | undefined, requestFingerprint: string) {
  if (!operationId) return null;
  const operation = await prisma.eventLog.findUnique({ where: { id: operationId }, select: { meta: true } });
  if (!operation) return null;
  const recorded = JSON.parse(operation.meta) as { requestFingerprint: string; result?: unknown };
  if (recorded.requestFingerprint !== requestFingerprint) {
    return NextResponse.json(errorResponse("training_score_request_conflict", "conflict"), { status: 409, headers: corsHeaders() });
  }
  if (recorded.result === undefined) {
    return NextResponse.json(errorResponse("training_score_already_applied", "conflict"), { status: 409, headers: corsHeaders() });
  }
  return NextResponse.json(successResponse(recorded.result), { headers: corsHeaders() });
}

const ANSWER_EXCERPT_MAX_CHARS = 240;

type ScoreAiResult = {
  score?: number;
  feedback: string;
  evidence: string;
  nextAction: string;
  rubricBreakdown: Record<string, number>;
  coachProblems: string;
  coachWhy: string;
  coachHowToFix: string;
  coachStructure: string;
  coachNext: string;
};

const SCORE_COACH_RULES = `6. 以 AI 教练视角输出 5 要素（每项 30-100 字，具体可执行，严禁空字符串）：
   - coachProblems: 哪里不好（指出具体失分点）
   - coachWhy: 为什么不好（原因分析）
   - coachHowToFix: 如何修改（给出可执行的修改方案）
   - coachStructure: 优秀答案应包含的完整结构或框架
   - coachNext: 下一次回答的提升方向`;

const SCORE_COACH_JSON_FIELDS = `,
  "coachProblems": "哪里不好",
  "coachWhy": "为什么不好",
  "coachHowToFix": "如何修改",
  "coachStructure": "优秀答案结构",
  "coachNext": "下一次提升方向"`;

const SCORE_SYSTEM_PROMPTS: Record<string, string> = {
  technical_explain: `你是一位资深技术面试官，正在评估候选人对技术问题的回答。请严格按照评分标准打分。

评分要求：
1. 根据评分标准逐项评估，给出每个维度的 0-100 分
2. 分维度得分最多保留两位小数。综合分由程序计算，请省略 score。
3. feedback 要具体指出回答的优点和不足，至少 50 字
4. evidence 是用户回答的摘要，最多 200 字，不能直接复制原文
5. nextAction 给出下一步训练建议
${SCORE_COACH_RULES}

输出 JSON 格式：
{
  "feedback": "具体评价",
  "evidence": "回答摘要",
  "nextAction": "下一步建议",
  "rubricBreakdown": {
    "accuracy": 0-100,
    "structure": 0-100,
    "depth": 0-100,
    "clarity": 0-100
  }${SCORE_COACH_JSON_FIELDS}
}

只输出 JSON，不要输出其他内容。`,
  project_deep_dive: `你是一位资深技术面试官，正在评估候选人对项目经历的深挖回答。请严格按照评分标准打分。

评分要求：
1. 根据评分标准逐项评估，给出每个维度的 0-100 分
2. 分维度得分最多保留两位小数。综合分由程序计算，请省略 score。
3. feedback 要具体指出回答的优点和不足，至少 50 字
4. evidence 是用户回答的摘要，最多 200 字，不能直接复制原文
5. nextAction 给出下一步训练建议
${SCORE_COACH_RULES}

输出 JSON 格式：
{
  "feedback": "具体评价",
  "evidence": "回答摘要",
  "nextAction": "下一步建议",
  "rubricBreakdown": {
    "projectContext": 0-100,
    "responsibility": 0-100,
    "technicalDepth": 0-100,
    "problemSolving": 0-100,
    "resultMetrics": 0-100
  }${SCORE_COACH_JSON_FIELDS}
}

只输出 JSON，不要输出其他内容。`,
  star_rewrite: `你是一位资深面试教练，正在评估候选人用 STAR 法则讲述经历的回答。请严格按照评分标准打分。

评分要求：
1. 根据评分标准逐项评估，给出每个维度的 0-100 分
2. 分维度得分最多保留两位小数。综合分由程序计算，请省略 score。
3. feedback 要具体指出回答的优点和不足，至少 50 字
4. evidence 是用户回答的摘要，最多 200 字，不能直接复制原文
5. nextAction 给出下一步训练建议
${SCORE_COACH_RULES}

输出 JSON 格式：
{
  "feedback": "具体评价",
  "evidence": "回答摘要",
  "nextAction": "下一步建议",
  "rubricBreakdown": {
    "situation": 0-100,
    "task": 0-100,
    "action": 0-100,
    "result": 0-100,
    "relevance": 0-100
  }${SCORE_COACH_JSON_FIELDS}
}

只输出 JSON，不要输出其他内容。`,
  generic: `你是一位资深中文面试教练，正在评估候选人的训练回答。请严格按照评分标准打分。

评分要求：
1. 根据评分标准逐项评估，给出每个维度的 0-100 分
2. 分维度得分最多保留两位小数。综合分由程序计算，请省略 score。
3. feedback 要具体指出回答的优点和不足，至少 50 字
4. evidence 是用户回答的摘要，最多 200 字，不能直接复制原文
5. nextAction 给出下一步训练建议
${SCORE_COACH_RULES}

输出 JSON 格式：
{
  "feedback": "具体评价",
  "evidence": "回答摘要",
  "nextAction": "下一步建议",
  "rubricBreakdown": {
    "relevance": 0-100,
    "structure": 0-100,
    "specificity": 0-100,
    "resilience": 0-100
  }${SCORE_COACH_JSON_FIELDS}
}

只输出 JSON，不要输出其他内容。`,
};

const SCORE_SCHEMA_BY_TASK_TYPE: Record<string, ZodType<ScoreAiResult>> = {
  technical_explain: TechnicalExplainScoreSchema,
  project_deep_dive: ProjectDeepDiveScoreSchema,
  star_rewrite: StarRewriteScoreSchema,
};

function buildScoreUserPrompt(params: { taskTitle: string; taskType?: string; weaknessDimension: string; taskDescription: string; rubricText: string; question: string; userAnswer: string }): string {
  const taskTypeLine = params.taskType ? `任务类型：${params.taskType}\n` : "";
  return `训练任务：${params.taskTitle}
${taskTypeLine}弱点维度：${params.weaknessDimension}
任务描述：${params.taskDescription}

评分标准：
${params.rubricText}

面试问题：${params.question}

候选人回答：
${params.userAnswer}`;
}

export async function POST(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    const body = await request.json();
    const { taskId, question, questionId, userAnswer } = body;
    const rescore = body?.rescore === true;

    if (typeof taskId !== "string" || !taskId || typeof question !== "string" || !question.trim() || typeof userAnswer !== "string") {
      return NextResponse.json(errorResponse("taskId, question and userAnswer are required", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    if (userAnswer.trim().length < 10) {
      return NextResponse.json(errorResponse("userAnswer must be at least 10 characters", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    if (question.length > MAX_AI_SCORE_QUESTION_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "问题内容过长，请精简后再试。", limit: MAX_AI_SCORE_QUESTION_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }
    if (userAnswer.length > MAX_AI_SCORE_ANSWER_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "回答内容过长，请精简后再试。", limit: MAX_AI_SCORE_ANSWER_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }

    const task = await prisma.trainingPlan.findFirst({ where: { id: taskId, userId } });
    if (!task) {
      return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
    }

    if (!SUPPORTED_TASK_TYPES.has(task.taskType)) {
      return NextResponse.json(errorResponse(`ai_scoring_not_supported_for_${task.taskType}`, "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const templateQuestionId = `task-template:${task.taskType}`;
    if (questionId !== undefined && questionId !== templateQuestionId) {
      return NextResponse.json(errorResponse("invalid_question_id", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const requestedQuestion = normalizeAnswerText(question);
    const storedQuestion = normalizeAnswerText(task.questionText || "");
    if (storedQuestion && requestedQuestion !== storedQuestion) {
      return NextResponse.json(errorResponse("question_text_mismatch", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const questionText = storedQuestion || requestedQuestion;
    const answerText = normalizeAnswerText(userAnswer);
    const templateKey = task.taskType as keyof typeof enMessages.trainingCenter.questionTemplate;
    const isCanonicalTemplate = !storedQuestion && questionId === templateQuestionId && (
      questionText === enMessages.trainingCenter.questionTemplate[templateKey] ||
      questionText === zhMessages.trainingCenter.questionTemplate[templateKey]
    );
    const questionFingerprint = fingerprint(isCanonicalTemplate ? ["template", questionId] : ["text", questionText]);
    const attemptFingerprint = fingerprint([questionFingerprint, answerText]);
    const requestAction = "followup";
    const requestActionId = getRequestActionId(request, requestAction);
    const scoreRequestKey = requestActionId ? `training_score_${requestActionId}` : undefined;
    const operationId = scoreRequestKey ? `training_score_write_${fingerprint([userId, scoreRequestKey])}` : undefined;
    const requestFingerprint = fingerprint([taskId, attemptFingerprint, questionText, rescore]);
    const discarded = await prisma.evidenceChain.findFirst({
      where: {
        userId, attemptFingerprint, memoryStatus: "deleted",
        ...(task.skillKey ? { caseId: task.caseId ?? "", dimension: task.skillKey } : { taskId }),
      },
      select: { id: true },
    });
    if (discarded) throw new DeletedTrainingObservationError();
    const replay = await replayTrainingScore(operationId, requestFingerprint);
    if (replay) return replay;

    if (task.status === "completed" && !rescore) {
      return NextResponse.json(errorResponse("task already completed", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    if (task.status === "skipped") {
      return NextResponse.json(errorResponse("task already skipped", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const rubric = getTrainingRubric(task.taskType, task.rubricKey);
    const rubricText = rubric.criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n");
    const isGenericScoring = !(task.taskType in SCORE_SCHEMA_BY_TASK_TYPE);

    const messages: ChatMessage[] = [
      { role: "system", content: SCORE_SYSTEM_PROMPTS[task.taskType] ?? SCORE_SYSTEM_PROMPTS.generic },
      {
        role: "user",
        content: buildScoreUserPrompt({
          taskTitle: task.title,
          taskType: isGenericScoring ? task.taskType : undefined,
          weaknessDimension: task.weaknessDimension,
          taskDescription: task.description,
          rubricText,
          question: questionText,
          userAnswer: answerText,
        }),
      },
    ];

    const weights = getTrainingScoreWeights(task.taskType);
    const scoreSchema = (SCORE_SCHEMA_BY_TASK_TYPE[task.taskType] ?? GenericTrainingScoreSchema)
      .refine(({ score, rubricBreakdown }) => score === undefined || Math.round(score) === calculateTrainingScore(weights, rubricBreakdown), {
        path: ["score"],
        message: "综合分与维度加权结果不一致，请省略 score。",
      });
    const { data: aiResult, meta } = await runAI<ScoreAiResult>({
      taskType: "followup",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages,
      schema: scoreSchema,
      rejectTruncatedOutput: true,
      signal: request.signal,
    });
    const score = calculateTrainingScore(weights, aiResult.rubricBreakdown);

    const isPro = true;

    const breakdownLines = Object.entries(aiResult.rubricBreakdown)
      .map(([k, v]) => `${k}:${v}`)
      .join("\n");

    const feedbackLines = [
      "scoreSource:ai_scored",
      breakdownLines,
      `feedback:${aiResult.feedback}`,
      `evidence:${aiResult.evidence}`,
      `coachProblems:${aiResult.coachProblems}`,
      `coachWhy:${aiResult.coachWhy}`,
      `coachHowToFix:${aiResult.coachHowToFix}`,
      `coachStructure:${aiResult.coachStructure}`,
      `coachNext:${aiResult.coachNext}`,
    ].join("\n");

    const operationResult = {
      taskId,
      caseId: task.caseId || "",
      score,
      scoreSource: "ai_scored",
      rubricBreakdown: aiResult.rubricBreakdown,
      feedback: aiResult.feedback,
      evidence: aiResult.evidence,
      nextAction: aiResult.nextAction,
      coachFeedback: isPro ? {
        problems: aiResult.coachProblems,
        why: aiResult.coachWhy,
        howToFix: aiResult.coachHowToFix,
        structure: aiResult.coachStructure,
        next: aiResult.coachNext,
      } : null,
    };

    const saved = await saveTrainingAttemptScore(userId, taskId, {
      score,
      feedback: feedbackLines,
      nextAction: aiResult.nextAction,
      questionFingerprint,
      attemptFingerprint,
      allowCompleted: rescore,
      operationId,
      requestFingerprint,
      operationResult,
      provenance: {
        sourceKind: "training_attempt",
        scoreSource: "ai_scored",
        rubricKey: rubric.key,
        rubricVersion: rubric.version,
        rubricBreakdownJson: JSON.stringify(aiResult.rubricBreakdown),
        questionText,
        answerExcerpt: Array.from(answerText).slice(0, ANSWER_EXCERPT_MAX_CHARS).join(""),
        questionDifficulty: task.difficulty,
        scorerProviderId: meta.providerId,
        scorerModel: meta.model,
      },
    });
    if (!saved) {
      return await replayTrainingScore(operationId, requestFingerprint) ??
        NextResponse.json(errorResponse("training_score_already_applied", "conflict"), { status: 409, headers: corsHeaders() });
    }

    let followUpTask = null;
    let followUpReason = "";
    if (saved.firstCompletion && !task.skillKey) {
      const followUp = await generateFollowUpTrainingFromCompletedTask(userId, taskId, {
        taskType: task.taskType,
        postScore: score,
        rubricBreakdown: aiResult.rubricBreakdown,
        scoreSource: "ai_scored",
        weaknessDimension: task.weaknessDimension,
        nextAction: aiResult.nextAction,
      });
      followUpTask = followUp.followUpTask;
      followUpReason = followUp.followUpReason;
    }

    const result = {
      ...operationResult,
      attemptId: saved.attemptId,
      attemptKind: saved.attemptKind,
      rescored: saved.rescored,
      reportId: saved.reportId ?? null,
      task: saved.task,
      followUpTask,
      followUpReason,
    };
    if (operationId && (followUpTask || followUpReason)) {
      await prisma.eventLog.updateMany({
        where: { id: operationId, meta: JSON.stringify(saved.eventMeta) },
        data: { meta: JSON.stringify({ ...saved.eventMeta, result }) },
      }).catch((error: unknown) => console.error("[ai-score POST] 保存重试结果的后续训练失败", error));
    }
    return NextResponse.json(successResponse(result), { headers: corsHeaders() });
  } catch (err) {
    if (err instanceof DeletedTrainingObservationError) {
      return NextResponse.json(errorResponse("training_observation_deleted", "conflict"), { status: 409, headers: corsHeaders() });
    }
    if (err instanceof AIError) {
      console.error("[ai-score POST] AI error", err.code, err.message);
      // 解析失败等模型错误统一映射：HTTP 502 + errorCode model_error（迁移前 aiScoreParseFailed 同语义）
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error("[ai-score POST] error", message);
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}
