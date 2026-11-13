import { NextResponse } from "next/server";
import { AIError, getSystemPrompt, httpStatusFor, type ChatMessage, type StreamChunk } from "@mianjingbao/ai";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON, extractPartialJSON } from "@/lib/json-parser";
import { AnalysisResultSchemaStrict, buildRepairPrompt, normalizeAnalysisResult, validateAnalysisResultStrict } from "@/lib/schemas";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { runAI, runAIStream, type RunMeta } from "@/lib/server/ai-runtime";
import type { JobType, ScoreDimensions, ProviderMeta } from "@/lib/types";
import { successResponse, errorResponse, type ErrorCode } from "@/lib/api-contract";
import { withRateLimit } from "@/lib/api-middleware";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getRequestActionId, getStoredAttempt, recordRequestAttempt } from "@/lib/server/request-attempt-service";
import { assertGlobalAiEnabled, getAiModelAccess } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromAnalysis } from "@/lib/server/training-task-service";
import { MAX_ANALYSIS_CONTENT_CHARS } from "@/lib/server/ai-cost-limits";
import { markPreparationCaseAnalyzed, upsertPreparationCaseForAnalysis } from "@/lib/server/preparation-case-service";
import { captureHistoryReport } from "@/lib/server/report-service";
const FAILED_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export const runtime = "nodejs";
export const maxDuration = 60;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function summarizeShape(value: unknown, depth = 0): unknown {
  if (depth > 2) return typeof value;
  if (Array.isArray(value)) {
    return { type: "array", length: value.length, sample: value.length > 0 ? summarizeShape(value[0], depth + 1) : undefined };
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return {
      type: "object",
      keys: Object.keys(record).slice(0, 30),
      fields: Object.fromEntries(Object.entries(record).slice(0, 12).map(([key, item]) => [key, summarizeShape(item, depth + 1)])),
    };
  }
  return typeof value;
}

function safeErrorMessage(err: unknown) {
  return err instanceof Error ? { name: err.name, message: err.message.slice(0, 180) } : { name: "Unknown", message: String(err).slice(0, 180) };
}

function summarizeSchemaErrors(errors?: string[]) {
  return (errors || []).slice(0, 12).map((item) => item.slice(0, 180));
}

function logAnalyzeIssue(phase: string, detail: Record<string, unknown>) {
  console.error("[analyze]", phase, detail);
}

function mapProviderError(err: unknown): { error: string; status: number; code: ErrorCode } {
  if (err instanceof AIError) {
    // Phase 3 canonical：code 与 error 均用统一错误码（不再标 legacy model_error）
    return { error: err.code, status: httpStatusFor(err.code), code: err.code };
  }
  return { error: "AI_PROVIDER_ERROR", status: 502, code: "AI_PROVIDER_ERROR" };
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

async function resolveAnalysisRecords(
  userId: string,
  raw: Record<string, unknown>,
  fallbackContent: string,
  fallbackCompany: string,
  fallbackRole: string,
  shouldSave: boolean
) {
  let content = fallbackContent;
  let companyName = fallbackCompany;
  let role = fallbackRole;
  let resumeId = typeof raw.resumeId === "string" ? raw.resumeId : "";
  let jdId = typeof raw.jdId === "string" ? raw.jdId : "";
  let jdText = String(raw.jdText || raw.jobDescription || "");
  const resumeText = String(raw.resumeText || "");

  if (resumeId) {
    const resume = await prisma.resume.findFirst({ where: { id: resumeId, userId }, select: { id: true, content: true } });
    if (resume) {
      resumeId = resume.id;
      if (!content) content = resume.content;
    } else {
      resumeId = "";
    }
  }

  if (shouldSave && !resumeId && resumeText.trim().length >= 10) {
    const resume = await prisma.resume.create({
      data: {
        title: "面试分析简历",
        content: resumeText,
        isDefault: true,
        userId,
      },
      select: { id: true },
    });
    resumeId = resume.id;
  }

  if (jdId) {
    const jd = await prisma.jobDescription.findFirst({
      where: { id: jdId, userId },
      select: { id: true, company: true, position: true, content: true },
    });
    if (jd) {
      jdId = jd.id;
      companyName = companyName || jd.company || "";
      role = role || jd.position || "";
      jdText = jdText || jd.content || "";
    } else {
      jdId = "";
    }
  }

  if (shouldSave && !jdId && (jdText || content).trim().length >= 10) {
    const jd = await prisma.jobDescription.create({
      data: {
        company: companyName || "未知公司",
        position: role || "未知职位",
        content: (jdText || content).slice(0, 5000),
        userId,
      },
      select: { id: true },
    });
    jdId = jd.id;
  }

  return { content, companyName, role, resumeId, jdId };
}

export const POST = withRateLimit(10, 60000)(async (request: Request) => {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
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
    const requestActionId = getRequestActionId(request, "analysis");
    const body = await request.json();
    const raw = body as Record<string, unknown>;
    let content = String(raw.content || raw.resumeText || "");
    const jobType = raw.jobType as JobType | undefined;
    const shouldSave = raw.saveToDb !== false;
    const bodyLocale = raw.locale as string | undefined;
    let companyName = String(raw.companyName || raw.company || "");
    let role = String(raw.role || raw.position || raw.jdTitle || "");
    const locale = resolveRequestLocale(request, bodyLocale);
    const linked = await resolveAnalysisRecords(userId, raw, content, companyName, role, shouldSave);
    content = linked.content;
    companyName = linked.companyName;
    role = linked.role;
    const analysisResumeId = linked.resumeId;
    const analysisJdId = linked.jdId;

    if (!content || typeof content !== "string" || content.trim().length < 20) {
      return NextResponse.json(errorResponse("input_too_short", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    if (content.length > MAX_ANALYSIS_CONTENT_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "输入内容过长，请精简后再试。", limit: MAX_ANALYSIS_CONTENT_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }

    const systemPrompt = `${getSystemPrompt(jobType || "general")}\n\n输出语言：${locale.startsWith("en") ? "English. All normal UI-facing analysis text must be in English." : "简体中文。所有普通用户可见分析文案必须使用中文。"}`;
    const transport = request.headers.get("x-transport") || (request.headers.get("accept")?.includes("application/json") ? "json" : "sse");
    const existingAttempt = await getStoredAttempt(userId, requestActionId);
    if (existingAttempt?.status === "success") {
      if (transport === "sse") {
        return sseReplay({ type: "done", ...(existingAttempt.data as Record<string, unknown>) }, remainingHeaders(rateLimitResult.remaining));
      }
      return NextResponse.json(successResponse(existingAttempt.data), { headers: corsHeaders() });
    }
    if (existingAttempt?.status === "failed" && Date.now() - existingAttempt.createdAt < FAILED_ATTEMPT_TTL_MS) {
      if (transport === "sse") {
        const error = existingAttempt.error || "analysis_validation_failed";
        return sseReplay({ type: "error", error, errorCode: error, code: "AI_PROVIDER_ERROR" }, remainingHeaders(rateLimitResult.remaining));
      }
      return NextResponse.json(errorResponse(existingAttempt.error || "analysis_validation_failed", "AI_OUTPUT_INVALID"), { status: 422, headers: corsHeaders() });
    }
    const aiRequestId = crypto.randomUUID();
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content },
    ];

    if (transport !== "sse") {
      const { data, meta } = await runAI({
        taskType: "analysis",
        userId,
        requestId: aiRequestId,
        messages,
        modelTier: "flash",
        signal: request.signal,
      });
      return handleJSONResponse(String(data ?? ""), systemPrompt, content, jobType || "general", rateLimitResult.remaining, shouldSave, providerMetaFrom(meta, "analysis"), userId, locale, requestActionId, analysisJdId, analysisResumeId);
    }

    const { stream: aiStream, meta: streamMeta } = await runAIStream({
      taskType: "analysis",
      userId,
      requestId: aiRequestId,
      messages,
      modelTier: "flash",
      signal: request.signal,
    });
    const preflighted = await preflightFirstChunk(aiStream);
    return handleSSEStream(preflighted, providerMetaFrom(streamMeta, "analysis"), systemPrompt, content, jobType || "general", rateLimitResult.remaining, shouldSave, userId, locale, requestActionId, analysisJdId, analysisResumeId);
  } catch (error) {
    const mapped = mapProviderError(error);
    logAnalyzeIssue("request_failed", { error: mapped.error, detail: safeErrorMessage(error) });
    return NextResponse.json(errorResponse(mapped.error, mapped.code), { status: mapped.status, headers: corsHeaders() });
  }
});

function resolveRequestLocale(request: Request, value?: string) {
  const headerLocale = request.headers.get("x-locale") || request.headers.get("accept-language") || "";
  const raw = value || headerLocale;
  return raw.toLowerCase().startsWith("en") ? "en" : "zh-CN";
}

function remainingHeaders(remaining: number) {
  return {
    ...corsHeaders(),
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-RateLimit-Remaining": String(remaining),
  };
}

function sseReplay(payload: Record<string, unknown>, headers: HeadersInit) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers });
}

async function saveAnalysisToDb(data: Record<string, unknown>, transcript: string, userId: string, jdId?: string, resumeId?: string): Promise<{ analysisId: string | null; caseId: string | null; trainingTasksCreated: number; saveStatus: string }> {
  let analysisId: string | null = null;
  let caseId: string | null = null;
  let trainingTasksCreated = 0;
  let saveStatus = "failed";

  try {
    const dims = (data.dimensions || {}) as Partial<ScoreDimensions>;
    const ap = data.actionPlan as Record<string, unknown> | undefined;
    const rfs = data.roleFitSummary as Record<string, unknown> | undefined;
    const caseRecord = await upsertPreparationCaseForAnalysis({ userId, resumeId, jdId });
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
          type: "analysis",
          title: `面试分析 - ${Number(data.overallScore) || 50}分`,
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
      const weakDimensions = (["logic", "expression", "professionalism", "structure", "depth"] as const).filter((k) => (dims[k] ?? 50) < 60);
      const topLossReasons = Array.isArray(data.weaknesses) ? (data.weaknesses as string[]).slice(0, 5) : [];
      const drillPlan = Array.isArray(data.drillPlan) ? (data.drillPlan as Array<{ type: string; title: string; targetWeakness: string; prompt: string; evaluationCriteria: string }>) : [];
      const dimensionScores: Record<string, number> = {};
      if (dims.logic != null) dimensionScores.logic = dims.logic;
      if (dims.expression != null) dimensionScores.expression = dims.expression;
      if (dims.professionalism != null) dimensionScores.professionalism = dims.professionalism;
      if (dims.structure != null) dimensionScores.structure = dims.structure;
      if (dims.depth != null) dimensionScores.depth = dims.depth;

      const created = await generateTrainingTasksFromAnalysis(userId, analysis.id, {
        weakDimensions,
        topLossReasons,
        drillPlan,
        dimensionScores,
        caseId,
      });
      trainingTasksCreated = created;
    } catch (err) {
      console.error("[analyze] TrainingPlan generation failed:", err instanceof Error ? err.message : String(err).slice(0, 200));
      saveStatus = "saved_training_failed";
    }
  } catch (err) {
    console.error("[analyze] Save to DB failed:", err instanceof Error ? err.message : String(err).slice(0, 200));
    saveStatus = "failed";
  }

  return { analysisId, caseId, trainingTasksCreated, saveStatus };
}

async function handleJSONResponse(
  raw: string,
  systemPrompt: string,
  content: string,
  jobType: string,
  remaining: number,
  shouldSave: boolean,
  providerMeta: ProviderMeta,
  userId: string,
  locale: string,
  requestActionId?: string,
  jdId?: string,
  resumeId?: string
) {
  const parsed = safeParseJSON(raw);

  if (parsed) {
    const validation = validateAnalysisResultStrict(parsed);
    if (validation.success) {
      if (shouldSave) {
        const saved = await saveAnalysisToDb(validation.data, content, userId, jdId, resumeId);
        const data = { result: validation.data, remaining, dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta };
        await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
        return NextResponse.json(successResponse(data), { headers: corsHeaders() });
      }
      const data = { result: validation.data, remaining, providerMeta };
      await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
      return NextResponse.json(successResponse(data), { headers: corsHeaders() });
    }

    const normalized = normalizeAnalysisResult(parsed, locale);
    if (normalized.success) {
      const repairableFields = new Set(["trendForecast", "topLossReasons", "trainingPlan", "shareCardCopy", "companyQuestionPattern", "personalityProfile", "interviewerCritique", "interviewerConcernAnalysis", "roleExpressionAdvice", "aiUsageExpressionAdvice", "roleFitSummary", "actionPlan", "drillPlan", "mockInterviewTopics", "perQuestion"]);
      const filteredWarnings = (validation.errors || []).filter((e) => {
        const field = e.split(".")[0].split(":")[0].trim();
        return !repairableFields.has(field);
      });
      if (shouldSave) {
        const saved = await saveAnalysisToDb(normalized.data, content, userId, jdId, resumeId);
        const data = { result: normalized.data, remaining, repaired: true, warnings: filteredWarnings, dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta };
        await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
        return NextResponse.json(successResponse(data), { headers: corsHeaders() });
      }
      const data = { result: normalized.data, remaining, repaired: true, warnings: filteredWarnings, providerMeta };
      await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
      return NextResponse.json(successResponse(data), { headers: corsHeaders() });
    }
    logAnalyzeIssue("normalize_failed_json", {
      rawShape: summarizeShape(parsed),
      strictErrors: summarizeSchemaErrors(validation.errors),
      normalizeErrors: summarizeSchemaErrors(normalized.errors),
    });

    const fallbackResult = await repairWithFlash(systemPrompt, content, validation.errors);
    if (fallbackResult) {
      if (shouldSave) {
        const saved = await saveAnalysisToDb(fallbackResult, content, userId, jdId, resumeId);
        const data = { result: fallbackResult, remaining, repaired: true, dbId: saved.analysisId, caseId: saved.caseId, saveStatus: saved.saveStatus, trainingTasksCreated: saved.trainingTasksCreated, providerMeta };
        await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
        return NextResponse.json(successResponse(data), { headers: corsHeaders() });
      }
      const data = { result: fallbackResult, remaining, repaired: true, providerMeta };
      await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
      return NextResponse.json(successResponse(data), { headers: corsHeaders() });
    }

    await recordRequestAttempt(userId, "analysis", requestActionId, "failed", { error: "analysis_normalize_failed" });
    return NextResponse.json(errorResponse("analysis_normalize_failed", "AI_OUTPUT_INVALID"), { status: 422, headers: corsHeaders() });
  }

  const partial = extractPartialJSON(raw);
  if (Object.keys(partial).length > 0) {
    const normalized = normalizeAnalysisResult(partial, locale);
    if (!normalized.success) {
      logAnalyzeIssue("normalize_failed_partial", {
        rawShape: summarizeShape(partial),
        normalizeErrors: summarizeSchemaErrors(normalized.errors),
      });
      await recordRequestAttempt(userId, "analysis", requestActionId, "failed", { error: "analysis_normalize_failed" });
      return NextResponse.json(errorResponse("analysis_normalize_failed", "AI_OUTPUT_INVALID"), { status: 422, headers: corsHeaders() });
    }
    let partialSaveResult = { analysisId: null as string | null, caseId: null as string | null, trainingTasksCreated: 0, saveStatus: "skipped" as string };
    if (shouldSave) {
      partialSaveResult = await saveAnalysisToDb(normalized.data, content, userId, jdId, resumeId);
    }
    const data = { result: normalized.data, remaining, repaired: true, partial: true, partialReason: "ai_response_truncated", dbId: partialSaveResult.analysisId, caseId: partialSaveResult.caseId, saveStatus: partialSaveResult.saveStatus, trainingTasksCreated: partialSaveResult.trainingTasksCreated, providerMeta };
    await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data });
    return NextResponse.json(successResponse(data), { headers: corsHeaders() });
  }

  logAnalyzeIssue("provider_invalid_json", { rawLength: raw.length });
  await recordRequestAttempt(userId, "analysis", requestActionId, "failed", { error: "provider_invalid_json" });
  return NextResponse.json(errorResponse("provider_invalid_json", "AI_OUTPUT_INVALID"), { status: 422, headers: corsHeaders() });
}

async function handleSSEStream(
  response: AsyncIterable<StreamChunk>,
  resolvedRoute: ProviderMeta,
  systemPrompt: string,
  content: string,
  jobType: string,
  remaining: number,
  shouldSave: boolean,
  userId: string,
  locale: string,
  requestActionId?: string,
  jdId?: string,
  resumeId?: string
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let fullContent = "";
      let finalEventSent = false;

      const enqueueError = async (error: string, code = "AI_PROVIDER_ERROR") => {
        finalEventSent = true;
        await recordRequestAttempt(userId, "analysis", requestActionId, "failed", { error });
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", error, errorCode: error, code, remaining })}\n\n`));
      };

      const enqueueDone = async (result: Record<string, unknown>, meta: Record<string, unknown> = {}) => {
        let dbId: string | undefined;
        let caseId: string | undefined;
        let saveStatus = "skipped";
        let trainingTasksCreated = 0;
        if (shouldSave) {
          const saved = await saveAnalysisToDb(result, content, userId, jdId, resumeId);
          dbId = saved.analysisId ?? undefined;
          caseId = saved.caseId ?? undefined;
          saveStatus = saved.saveStatus;
          trainingTasksCreated = saved.trainingTasksCreated;
        }
        const donePayload = {
          type: "done",
          result,
          remaining,
          dbId,
          caseId,
          saveStatus,
          trainingTasksCreated,
          providerMeta: { providerId: resolvedRoute.providerId, model: resolvedRoute.model, isFallback: resolvedRoute.isFallback, routeReason: resolvedRoute.routeReason },
          ...meta,
        };
        await recordRequestAttempt(userId, "analysis", requestActionId, "success", { data: donePayload });
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(donePayload)}\n\n`));
        finalEventSent = true;
      };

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
            await enqueueDone(validation.data);
          } else {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "validating", message: "validating" })}\n\n`));

            const normalized = normalizeAnalysisResult(parsed, locale);
            if (normalized.success) {
              await enqueueDone(normalized.data, { repaired: true, warnings: validation.errors });
            } else {
              logAnalyzeIssue("normalize_failed_sse", {
                rawShape: summarizeShape(parsed),
                strictErrors: summarizeSchemaErrors(validation.errors),
                normalizeErrors: summarizeSchemaErrors(normalized.errors),
              });
              const fallbackResult = await repairWithFlash(systemPrompt, content, validation.errors);
              if (fallbackResult) {
                await enqueueDone(fallbackResult, { repaired: true });
              } else {
                await enqueueError("analysis_normalize_failed");
              }
            }
          }
        } else {
          const partial = extractPartialJSON(fullContent);
          if (Object.keys(partial).length > 0) {
            const normalized = normalizeAnalysisResult(partial, locale);
            if (normalized.success) {
              await enqueueDone(normalized.data, { repaired: true, partial: true, partialReason: "ai_response_truncated" });
            } else {
              logAnalyzeIssue("normalize_failed_sse_partial", {
                rawShape: summarizeShape(partial),
                normalizeErrors: summarizeSchemaErrors(normalized.errors),
              });
              await enqueueError("analysis_normalize_failed");
            }
          } else {
            logAnalyzeIssue("provider_invalid_json_sse", { rawLength: fullContent.length });
            await enqueueError("provider_invalid_json");
          }
        }
      } catch (err) {
        const mapped = mapProviderError(err);
        logAnalyzeIssue("stream_failed", { error: mapped.error, detail: safeErrorMessage(err) });
        if (!finalEventSent) {
          const errorPayload = { type: "error", error: mapped.error, errorCode: mapped.error, code: mapped.code };
          await recordRequestAttempt(userId, "analysis", requestActionId, "failed", { error: errorPayload.error });
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(errorPayload)}\n\n`));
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
      taskType: "analysis",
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
    logAnalyzeIssue(err instanceof AIError && err.code === "AI_OUTPUT_INVALID" ? "repair_validation_failed" : "repair_with_flash_failed", { detail: safeErrorMessage(err) });
    return null;
  }
}
