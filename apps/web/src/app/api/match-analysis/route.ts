import { NextResponse } from "next/server";
import { AIError, getMatchAnalysisPrompt, httpStatusFor, type ChatMessage, type StreamChunk } from "@mianjingbao/ai";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON, extractPartialJSON } from "@/lib/json-parser";
import {
  AnalysisResultSchemaStrict,
  buildRepairPrompt,
  repairAnalysisResult,
  validateAnalysisResultLoose,
  validateAnalysisResultStrict,
} from "@/lib/schemas";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { runAI, runAIStream, type RunMeta } from "@/lib/server/ai-runtime";
import type { JobType, ScoreDimensions, ProviderMeta } from "@/lib/types";
import { errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { assertGlobalAiEnabled, getAiModelAccess } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromAnalysis } from "@/lib/server/training-task-service";
import { isSmokeTestRequest } from "@/lib/server/smoke-test-guard";
import { MAX_RESUME_TEXT_CHARS, MAX_JD_TEXT_CHARS, MAX_MATCH_TOTAL_CHARS } from "@/lib/server/ai-cost-limits";
import { markPreparationCaseAnalyzed, upsertPreparationCaseForAnalysis } from "@/lib/server/preparation-case-service";
import { captureHistoryReport } from "@/lib/server/report-service";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function providerMetaFrom(meta: RunMeta, taskType: string): ProviderMeta {
  return {
    providerId: meta.providerId as ProviderMeta["providerId"],
    model: meta.model,
    isFallback: meta.fallbackUsed,
    routeReason: `${meta.modelTier}_for_${taskType}`,
  };
}

/** 预拉取第一个 chunk：把流建立期（网络连接等）的失败提前暴露为同步错误，保持迁移前「setup 失败返回 JSON 错误」的状态语义；首个 chunk 原样保留给消费方。 */
async function preflightFirstChunk(stream: AsyncIterable<StreamChunk>): Promise<AsyncIterable<StreamChunk>> {
  const iterator = stream[Symbol.asyncIterator]();
  const first = await iterator.next();
  return {
    [Symbol.asyncIterator]: () =>
      (async function* () {
        if (!first.done) yield first.value;
        yield* { [Symbol.asyncIterator]: () => iterator };
      })(),
  };
}

async function resolveMatchInput(userId: string, raw: Record<string, unknown>) {
  const resumeText = String(raw.resumeText || "");
  const jdText = String(raw.jdText || raw.jobDescription || "");
  const resumeHint = typeof raw.resumeId === "string" ? raw.resumeId : "";
  const jdHint = typeof raw.jdId === "string" ? raw.jdId : "";
  const companyInput = raw.companyName ?? raw.company;
  const roleInput = raw.role ?? raw.position ?? raw.jdTitle;
  const companyName = String(companyInput ?? "");
  const role = String(roleInput ?? "");

  const resumeSelect = { id: true, content: true } as const;
  const jdSelect = { id: true, company: true, position: true, content: true } as const;
  const jdMetadata = {
    company: companyName || "未知公司",
    position: role || "未知职位",
  };
  const resumeHintWhere = { id: resumeHint, userId, content: resumeText || undefined };
  const jdHintWhere = {
    id: jdHint,
    userId,
    content: jdText || undefined,
    company: jdText && companyInput != null ? jdMetadata.company : undefined,
    position: jdText && roleInput != null ? jdMetadata.position : undefined,
  };
  let resume = resumeHint ? await prisma.resume.findFirst({ where: resumeHintWhere, select: resumeSelect }) : null;
  let jd = jdHint ? await prisma.jobDescription.findFirst({ where: jdHintWhere, select: jdSelect }) : null;

  if (!resume && resumeText) {
    resume = await prisma.resume.findFirst({
      where: { userId, content: resumeText },
      orderBy: { createdAt: "desc" },
      select: resumeSelect,
    });
  }
  if (!jd && jdText) {
    jd = await prisma.jobDescription.findFirst({
      where: { userId, content: jdText, ...jdMetadata },
      orderBy: { createdAt: "desc" },
      select: jdSelect,
    });
  }

  return {
    resumeText: resume?.content ?? resumeText,
    jdText: jd?.content ?? jdText,
    resumeId: resume?.id,
    jdId: jd?.id,
    companyName: jd?.company || companyName,
    role: jd?.position || role,
  };
}

export async function POST(request: Request) {
  const isSmokeTest = isSmokeTestRequest(request);
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!isSmokeTest && !rateLimitResult.allowed) {
    return NextResponse.json(
      errorResponse("rate_limited", "rate_limited"),
      { status: 429, headers: { ...corsHeaders(), "Retry-After": String(Math.ceil((rateLimitResult.resetAt - Date.now()) / 1000)) } }
    );
  }

  try {
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    const userId = await getRequestUserId(request);
    // 保留 paid 用户探测（guard 链路与迁移前一致；模型层级由 ai-runtime 显式决定）
    await getAiModelAccess(userId);
    const body = await request.json();
    const raw = body as Record<string, unknown>;
    const jobType = raw.jobType as string | undefined;
    const match = await resolveMatchInput(userId, raw);
    const { resumeText, jdText, companyName, role } = match;

    if (!resumeText || typeof resumeText !== "string" || resumeText.trim().length < 20) {
      return NextResponse.json(errorResponse("resume_text_too_short", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    if (!jdText || typeof jdText !== "string" || jdText.trim().length < 20) {
      return NextResponse.json(errorResponse("jd_text_too_short", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    if (resumeText.length > MAX_RESUME_TEXT_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "简历内容过长，请精简后再试。", limit: MAX_RESUME_TEXT_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }
    if (jdText.length > MAX_JD_TEXT_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "JD内容过长，请精简后再试。", limit: MAX_JD_TEXT_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }
    if (resumeText.length + jdText.length > MAX_MATCH_TOTAL_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "简历和JD总长度过长，请精简后再试。", limit: MAX_MATCH_TOTAL_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }

    const resumeId = match.resumeId ?? (await prisma.resume.create({
      data: { title: "岗位匹配简历", content: resumeText, isDefault: true, userId },
      select: { id: true },
    })).id;
    const jdId = match.jdId ?? (await prisma.jobDescription.create({
      data: { company: companyName || "未知公司", position: role || "未知职位", content: jdText, userId },
      select: { id: true },
    })).id;

    const systemPrompt = getMatchAnalysisPrompt((jobType as JobType) || "general");
    const userMessage = `【简历】\n${resumeText}\n\n【JD】\n${jdText}`;
    const transcript = userMessage;

    const aiRequestId = crypto.randomUUID();
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userMessage },
    ];
    const { stream: aiStream, meta } = await runAIStream({
      taskType: "match_analysis",
      userId,
      requestId: aiRequestId,
      messages,
      modelTier: "flash",
      signal: request.signal,
    });
    const preflighted = await preflightFirstChunk(aiStream);
    return handleSSEStream(preflighted, providerMetaFrom(meta, "match_analysis"), systemPrompt, userMessage, transcript, (jobType as JobType) || "general", rateLimitResult.remaining, resumeId, jdId, companyName, role, userId);
  } catch (err) {
    console.error("Match analysis error:", err instanceof AIError ? err.code : "internal_error");
    if (err instanceof AIError) {
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

async function saveMatchAnalysisToDb(
  data: Record<string, unknown>,
  transcript: string,
  userId: string,
  resumeId?: string,
  jdId?: string,
  companyName?: string,
  role?: string
): Promise<{ analysisId: string | null; caseId: string | null; trainingTasksCreated: number; saveStatus: string }> {
  let analysisId: string | null = null;
  let caseId: string | null = null;
  let trainingTasksCreated = 0;
  let saveStatus = "failed";

  try {
    const dims = (data.dimensions || {}) as Partial<ScoreDimensions>;
    const ap = data.actionPlan as Record<string, unknown> | undefined;
    const rfs = data.roleFitSummary as Record<string, unknown> | undefined;
    const caseRecord = await upsertPreparationCaseForAnalysis({ userId, resumeId, jdId, company: companyName, role });
    caseId = caseRecord.id;

    const analysis = await prisma.analysis.create({
      data: {
        overallScore: Number(data.overallScore) || 50,
        logic: dims.logic ?? 50,
        expression: dims.expression ?? 50,
        professionalism: dims.professionalism ?? 50,
        structure: dims.structure ?? 50,
        depth: dims.depth ?? 50,
        summary: String(data.summary || ""),
        transcript,
        nextBestAction: String(data.nextBestAction || ""),
        strengths: JSON.stringify(data.strengths || []),
        weaknesses: JSON.stringify(data.weaknesses || []),
        suggestions: JSON.stringify(data.suggestions || []),
        perQuestion: JSON.stringify(data.perQuestion || []),
        drillPlan: JSON.stringify(data.drillPlan || []),
        mockInterviewTopics: JSON.stringify(data.mockInterviewTopics || []),
        roleFitScore: Number(rfs?.fitScore) || 0,
        bestFitRoles: JSON.stringify(rfs?.bestFitRoles || []),
        gapAnalysis: String(rfs?.gapAnalysis || ""),
        actionPlan: JSON.stringify(ap || {}),
        resumeHighlights: JSON.stringify(data.resumeHighlights || []),
        resumeWeaknesses: JSON.stringify(data.resumeWeaknesses || []),
        jdMatchScore: Number(data.jdMatchScore) || 0,
        jdFitPoints: JSON.stringify(data.jdFitPoints || []),
        riskPoints: JSON.stringify(data.riskPoints || []),
        userId,
        resumeId: resumeId || undefined,
        jdId: jdId || undefined,
        caseId: caseId || undefined,
      },
    });

    analysisId = analysis.id;
    saveStatus = "saved";
    await markPreparationCaseAnalyzed(caseId, analysis.id).catch(() => {});

    try {
      const history = await prisma.historyRecord.create({
        data: {
          type: "match_analysis",
          title: `匹配度分析 - ${Number(data.jdMatchScore) || 0}分`,
          summary: String(data.summary || "").slice(0, 200),
          score: Number(data.overallScore) || 50,
          detail: JSON.stringify(data),
          userId,
          analysisId: analysis.id,
        },
      });
      void captureHistoryReport(userId, history.id);
    } catch {}

    try {
      const dimsForTraining = (data.dimensions || {}) as Partial<ScoreDimensions>;
      const weakDimensions = (["logic", "expression", "professionalism", "structure", "depth"] as const)
        .filter((k) => (dimsForTraining[k] ?? 50) < 60);
      const topLossReasons = Array.isArray(data.weaknesses) ? data.weaknesses.map(String) : [];
      const drillPlan = Array.isArray(data.drillPlan) ? data.drillPlan : [];
      const dimensionScores: Record<string, number> = {};
      for (const k of ["logic", "expression", "professionalism", "structure", "depth"] as const) {
        dimensionScores[k] = dimsForTraining[k] ?? 50;
      }

      const created = await generateTrainingTasksFromAnalysis(userId, analysis.id, {
        weakDimensions,
        topLossReasons,
        drillPlan,
        dimensionScores,
        caseId,
      });
      trainingTasksCreated = created;
    } catch (err) {
      console.error("[match-analysis] TrainingPlan generation failed:", err instanceof Error ? err.message : String(err).slice(0, 200));
      saveStatus = "saved_training_failed";
    }
  } catch (err) {
    console.error("[match-analysis] Save to DB failed:", err instanceof Error ? err.message : String(err).slice(0, 200));
    saveStatus = "failed";
  }

  return { analysisId, caseId, trainingTasksCreated, saveStatus };
}

async function handleSSEStream(
  response: AsyncIterable<StreamChunk>,
  resolvedRoute: ProviderMeta,
  systemPrompt: string,
  userMessage: string,
  transcript: string,
  jobType: JobType,
  remaining: number,
  resumeId: string | undefined,
  jdId: string | undefined,
  companyName: string | undefined,
  role: string | undefined,
  userId: string
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let fullContent = "";
      let validationPassed = false;

      try {
        for await (const chunk of response) {
          const delta = chunk.delta;
          if (delta) {
            fullContent += delta;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "delta", content: delta })}\n\n`));
          }
        }

        const parsed = safeParseJSON(fullContent);

        if (parsed) {
          const validation = validateAnalysisResultStrict(parsed);
          if (validation.success) {
            validationPassed = true;
            const saved = await saveMatchAnalysisToDb(validation.data, transcript, userId, resumeId, jdId, companyName, role);
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "done", result: validation.data, remaining, dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta: { providerId: resolvedRoute.providerId, model: resolvedRoute.model, isFallback: resolvedRoute.isFallback, routeReason: resolvedRoute.routeReason } })}\n\n`)
            );
          } else {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "validating", message: "validating" })}\n\n`));

            const repaired = repairAnalysisResult(parsed);
            const looseValidation = validateAnalysisResultLoose(repaired);
            if (looseValidation.success && looseValidation.data) {
              validationPassed = true;
              const saved = await saveMatchAnalysisToDb(looseValidation.data, transcript, userId, resumeId, jdId, companyName, role);
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "done", result: looseValidation.data, remaining, repaired: true, dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta: { providerId: resolvedRoute.providerId, model: resolvedRoute.model, isFallback: resolvedRoute.isFallback, routeReason: resolvedRoute.routeReason } })}\n\n`
                )
              );
            } else {
              const fallbackResult = await repairWithFlash(systemPrompt, userMessage, validation.errors);
              if (fallbackResult) {
                validationPassed = true;
                const saved = await saveMatchAnalysisToDb(fallbackResult, transcript, userId, resumeId, jdId, companyName, role);
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "done", result: fallbackResult, remaining, repaired: true, dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta: { providerId: resolvedRoute.providerId, model: resolvedRoute.model, isFallback: resolvedRoute.isFallback, routeReason: resolvedRoute.routeReason } })}\n\n`
                  )
                );
              } else {
                const saved = await saveMatchAnalysisToDb(repaired, transcript, userId, resumeId, jdId, companyName, role);
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "done", result: repaired, remaining, repaired: true, partial: true, partialReason: "ai_response_truncated", dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta: { providerId: resolvedRoute.providerId, model: resolvedRoute.model, isFallback: resolvedRoute.isFallback, routeReason: resolvedRoute.routeReason } })}\n\n`
                  )
                );
              }
            }
          }
        } else {
          const partial = extractPartialJSON(fullContent);
          if (Object.keys(partial).length > 0) {
            const repaired = repairAnalysisResult(partial);
            const saved = await saveMatchAnalysisToDb(repaired, transcript, userId, resumeId, jdId, companyName, role);
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: "done", result: repaired, remaining, repaired: true, partial: true, partialReason: "ai_response_truncated", dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta: { providerId: resolvedRoute.providerId, model: resolvedRoute.model, isFallback: resolvedRoute.isFallback, routeReason: resolvedRoute.routeReason } })}\n\n`)
            );
          } else {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", error: "parse_failed", remaining })}\n\n`));
          }
        }
      } catch (err) {
        console.error("Match analysis stream error:", err instanceof AIError ? err.code : "internal_error");
        if (!validationPassed) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", error: "service_error" })}\n\n`));
        }
      } finally {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      ...corsHeaders(),
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-RateLimit-Remaining": String(remaining),
    },
  });
}

async function repairWithFlash(
  originalSystemPrompt: string,
  content: string,
  validationErrors: string[]
): Promise<Record<string, unknown> | null> {
  try {
    const repairPrompt = buildRepairPrompt(validationErrors);
    const { data } = await runAI({
      taskType: "match_analysis",
      modelTier: "flash",
      messages: [
        { role: "system", content: originalSystemPrompt },
        { role: "user", content },
        { role: "assistant", content: "My previous JSON output had missing fields, I will fix it now." },
        { role: "user", content: repairPrompt },
      ],
      schema: AnalysisResultSchemaStrict,
      maxRepairRounds: 1,
    });
    return data as Record<string, unknown>;
  } catch (err) {
    console.error("Match analysis repair with flash failed:", err instanceof AIError ? err.code : "internal_error");
    return null;
  }
}
