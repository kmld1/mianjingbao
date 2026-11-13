import { NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { MOCK_INTERVIEW_SYSTEM_PROMPT, MOCK_INTERVIEW_FINAL_PROMPT, AIError, httpStatusFor, buildDataUserMessage } from "@mianjingbao/ai";
import { MockInterviewTurnSchema } from "@/lib/schemas";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import type { TaskType, ScoreDimensions } from "@/lib/types";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { withRateLimit } from "@/lib/api-middleware";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getRequestActionId, getStoredAttempt, recordRequestAttempt } from "@/lib/server/request-attempt-service";
import { assertGlobalAiEnabled, getAiModelAccess } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromMockInterview } from "@/lib/server/training-task-service";
import { runAI, type RunMeta } from "@/lib/server/ai-runtime";
import { captureHistoryReport } from "@/lib/server/report-service";

type MockInterviewTurnData = z.infer<typeof MockInterviewTurnSchema>;

export const maxDuration = 60;
export const runtime = "nodejs";
const FAILED_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function compactText(value: unknown, max = 600) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > max ? text.slice(0, max) : text;
}

function providerMetaFrom(meta: RunMeta, taskType: string) {
  return {
    providerId: meta.providerId,
    model: meta.model,
    modelTier: meta.modelTier,
    isFallback: meta.fallbackUsed,
    routeReason: `${meta.modelTier}_for_${taskType}`,
  };
}

/** 面试背景（interviewType/薄弱项/差距/高频挂点/公司风格）是 untrusted 用户数据：只进 user message 的 data block。 */
function buildBackgroundDataBlocks(opts: { interviewType?: string; weakAreas?: string[]; gapContext?: string; weakContext?: string; companyStyle?: string }): { label: string; content: string }[] {
  const blocks: { label: string; content: string }[] = [];
  if (opts.interviewType) blocks.push({ label: "interview_type", content: opts.interviewType });
  if (opts.weakAreas && opts.weakAreas.length > 0) blocks.push({ label: "weak_areas", content: opts.weakAreas.join("、") });
  if (opts.gapContext) blocks.push({ label: "gap_context", content: compactText(opts.gapContext, 300) });
  if (opts.weakContext) blocks.push({ label: "weak_context", content: compactText(opts.weakContext, 300) });
  if (opts.companyStyle) blocks.push({ label: "company_style", content: compactText(opts.companyStyle, 300) });
  return blocks;
}

export const POST = withRateLimit(5, 60000)(async (request: Request) => {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(errorResponse("rate_limited", "rate_limited"), { status: 429, headers: corsHeaders() });
  }

  let userId = "";
  let requestActionId: string | undefined;
  let requestAction: "mock_interview" | "pressure_interview" = "mock_interview";
  try {
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    userId = await getRequestUserId(request);
    // 保留 paid 用户探测（guard 链路与迁移前一致；模型层级由 runAI 的 modelTier 显式决定）
    await getAiModelAccess(userId);
    const body = await request.json();
    const { messages, action, interviewType, weakAreas, pressureMode, gapContext, weakContext, companyStyle, locale } = body as {
      messages?: { role: string; content: string }[];
      action: "start" | "continue";
      interviewType?: string;
      weakAreas?: string[];
      pressureMode?: "gentle" | "standard" | "pressure" | "brutal";
      gapContext?: string;
      weakContext?: string;
      companyStyle?: string;
      locale?: string;
    };
    const outputLanguage = locale?.toLowerCase().startsWith("en") ? "English" : "简体中文";

    requestAction = pressureMode && pressureMode !== "standard" ? "pressure_interview" : "mock_interview";
    requestActionId = getRequestActionId(request, requestAction);
    if (action === "start") {
      const existingAttempt = await getStoredAttempt(userId, requestActionId);
      if (existingAttempt?.status === "success") {
        return NextResponse.json(successResponse(existingAttempt.data), { headers: corsHeaders() });
      }
      if (existingAttempt?.status === "failed" && Date.now() - existingAttempt.createdAt < FAILED_ATTEMPT_TTL_MS) {
        return NextResponse.json(errorResponse(existingAttempt.error || "provider_timeout", "model_error"), { status: 504, headers: corsHeaders() });
      }
    }

    const taskType: TaskType = pressureMode && pressureMode !== "standard" ? "pressure_interview" : "mock_interview";

    if (action === "start") {
      const pressureContext = pressureMode && pressureMode !== "standard"
        ? `\n\n当前面试压力模式：${pressureMode}。${pressureMode === "gentle" ? "请温和鼓励，给提示引导，不追问太深。" : pressureMode === "pressure" ? "请适度施压，会打断、质疑、追问、要求举证，但保持专业。" : pressureMode === "brutal" ? "请像最严格的大厂面试官，不羞辱但有真实压迫感，会打断、质疑、深挖、反问、要求举证。" : ""}`
        : "";

      const systemContent = `你是专业面试官。请快速开始一场模拟面试，只输出严格 JSON：{"nextQuestion":"<第一题，30字以内>"}。不要生成评估报告。输出语言：${outputLanguage}。${pressureContext}`;

      const { data: firstTurn, meta } = await runAI<{ nextQuestion: string }>({
        taskType,
        userId,
        requestId: crypto.randomUUID(),
        modelTier: "flash",
        messages: [
          { role: "system", content: systemContent },
          {
            role: "user",
            content: buildDataUserMessage({
              instruction: "请开始面试，基于以下背景信息出第一题。",
              data: buildBackgroundDataBlocks({ interviewType, weakAreas, gapContext, weakContext, companyStyle }),
            }),
          },
        ],
        schema: MockInterviewTurnSchema.pick({ nextQuestion: true }),
        maxRepairRounds: 1,
      });

      const responseData = { content: firstTurn.nextQuestion, providerMeta: providerMetaFrom(meta, taskType) };
      await recordRequestAttempt(userId, requestAction, requestActionId, "success", { data: responseData });
      return NextResponse.json(successResponse(responseData), { headers: corsHeaders() });
    }

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(errorResponse("no_messages", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const sanitizedMessages = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role as "user" | "assistant", content: String(m.content) }));

    if (sanitizedMessages.length === 0) {
      return NextResponse.json(errorResponse("no_messages", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const isFinished = sanitizedMessages.length >= 12;

    const pressureContext = pressureMode && pressureMode !== "standard"
      ? `\n\n当前面试压力模式：${pressureMode}。${pressureMode === "gentle" ? "请温和鼓励，给提示引导，不追问太深。" : pressureMode === "pressure" ? "请适度施压，会打断、质疑、追问、要求举证，但保持专业。" : pressureMode === "brutal" ? "请像最严格的大厂面试官，不羞辱但有真实压迫感，会打断、质疑、深挖、反问、要求举证。" : ""}`
      : "";

    const avatarFieldsInstruction = `

额外输出以下虚拟面试官字段：
"avatarType": "<big_tech|startup|soe|foreign|tech_driven|business_driven|strict_pressure|casual>",
"avatarMood": "<neutral|serious|friendly|stern|impressed|skeptical|encouraging>",
"avatarState": "<welcome|questioning|challenging|approving|pressuring|summarizing|listening|thinking>",
"avatarTone": "<面试官当前语气描述，10字以上>",
"interviewerStyle": "<面试官风格描述，15字以上>",
"pressureLevel": <number 1-10>,
"nextBestAction": "<面试官下一步最佳动作，10字以上>",
"confidenceNote": "<面试官对候选人的信心备注，15字以上>"`;

    const languageInstruction = `\n\n输出语言：${outputLanguage}。所有用户可见内容必须使用该语言。`;
    const systemContent = isFinished
      ? MOCK_INTERVIEW_SYSTEM_PROMPT + languageInstruction + pressureContext + "\n\n" + MOCK_INTERVIEW_FINAL_PROMPT + avatarFieldsInstruction
      : MOCK_INTERVIEW_SYSTEM_PROMPT + languageInstruction + pressureContext + avatarFieldsInstruction;

    const { data: turn, meta } = await runAI<MockInterviewTurnData>({
      taskType,
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: systemContent },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "以下是本次模拟面试的背景信息与对话记录，请继续面试并评估候选人表现。",
            data: buildBackgroundDataBlocks({ interviewType, weakAreas, gapContext, weakContext, companyStyle }),
          }),
        },
        ...sanitizedMessages,
      ],
      schema: MockInterviewTurnSchema,
      maxRepairRounds: 1,
    });
    const data = turn as MockInterviewTurnData & Record<string, unknown>;

    let trainingCreatedCount = 0;
    let trainingError = "";
    let trainingGenerationStatus: "ok" | "failed" | "skipped" = "skipped";

    if (isFinished) {
      const dims = (data.dimensions || {}) as Partial<ScoreDimensions>;
      const detailPayload: {
        status: "completed" | "training_failed";
        source: string;
        version: number;
        interviewType: string | undefined;
        dimensions: Partial<ScoreDimensions>;
        strengths: unknown;
        weaknesses: unknown;
        suggestions: unknown;
        drillPlan: unknown;
        nextBestAction: unknown;
        pressureMode: string | undefined;
        messages: { role: string; content: string }[] | undefined;
        trainingError?: string;
        trainingLastAttemptAt?: string;
      } = {
        status: "completed",
        source: "mock_interview",
        version: 1,
        interviewType,
        dimensions: dims,
        strengths: data.strengths || [],
        weaknesses: data.weaknesses || [],
        suggestions: data.suggestions || [],
        drillPlan: data.drillPlan || [],
        nextBestAction: data.nextBestAction || "",
        pressureMode,
        messages,
      };

      const hr = await prisma.historyRecord.create({
        data: {
          type: "mock_interview",
          title: `Mock Interview - ${interviewType || "first_round"}`,
          summary: String(data.summary || ""),
          score: Number(data.overallScore) || 0,
          detail: JSON.stringify(detailPayload),
          userId,
        },
      });
      void captureHistoryReport(userId, hr.id);

      const weaknesses = Array.isArray(data.weaknesses) ? (data.weaknesses as string[]) : [];
      const drillPlan = Array.isArray(data.drillPlan) ? (data.drillPlan as Array<{ type: string; title: string; targetWeakness: string }>) : [];
      const dimensionScores: Record<string, number> = {};
      for (const k of ["logic", "expression", "professionalism", "structure", "depth"] as const) {
        if (dims[k] != null) dimensionScores[k] = dims[k]!;
      }
      try {
        trainingCreatedCount = await generateTrainingTasksFromMockInterview(userId, hr.id, {
          weaknesses,
          drillPlan,
          interviewType,
          dimensions: dimensionScores,
          overallScore: Number(data.overallScore) || 0,
        });
      } catch (trainingErr) {
        trainingError = trainingErr instanceof Error ? trainingErr.message : String(trainingErr);
        console.error("Generate training tasks failed:", trainingErr);
      }
      if (trainingCreatedCount === 0) {
        detailPayload.status = "training_failed";
        detailPayload.trainingError = trainingError || "no_training_tasks_generated";
        detailPayload.trainingLastAttemptAt = new Date().toISOString();
        await prisma.historyRecord.update({
          where: { id: hr.id },
          data: { detail: JSON.stringify(detailPayload) },
        });
        trainingGenerationStatus = "failed";
      } else {
        trainingGenerationStatus = "ok";
      }
    }

    return NextResponse.json(successResponse({
      ...turn,
      providerMeta: providerMetaFrom(meta, taskType),
      ...(trainingGenerationStatus !== "skipped" ? {
        trainingMeta: {
          createdCount: trainingCreatedCount,
          status: trainingGenerationStatus,
          error: trainingError || undefined,
        },
      } : {}),
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Mock interview error:", err);
    if (err instanceof AIError) {
      const status = httpStatusFor(err.code);
      if (status === 504 && userId) {
        await recordRequestAttempt(userId, requestAction, requestActionId, "failed", { error: err.code }).catch(() => {});
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status, headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("provider_unknown_error", "model_error"), { status: 502, headers: corsHeaders() });
  }
});
