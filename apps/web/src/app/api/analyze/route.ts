import type { Prisma } from "@/generated/prisma/client";
import { NextResponse } from "next/server";
import { AIError, getSystemPrompt, httpStatusFor, isOutputCompletionError, type ChatMessage, type StreamChunk } from "@mianjingbao/ai";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

import { AnalysisResultSchemaStrict, buildRepairPrompt, parseCompleteAnalysisJson, type AnalysisResultData } from "@/lib/schemas";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { runAI, runAIStream, type RunMeta } from "@/lib/server/ai-runtime";
import type { JobType, ProviderMeta } from "@/lib/types";
import { successResponse, errorResponse, type ErrorCode } from "@/lib/api-contract";
import { withRateLimit } from "@/lib/api-middleware";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getRequestActionId } from "@/lib/server/request-attempt-service";
import {
  AnalysisRequestConflict,
  analysisAttemptKey,
  commitAnalysisResult,
  getAnalysisAttempt,
  recordAnalysisFailure,
} from "@/lib/server/analysis-attempt-service";
import { assertGlobalAiEnabled, getAiModelAccess } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromAnalysis } from "@/lib/server/training-task-service";
import { MAX_ANALYSIS_CONTENT_CHARS } from "@/lib/server/ai-cost-limits";
import { markPreparationCaseAnalyzed, upsertPreparationCaseForAnalysis } from "@/lib/server/preparation-case-service";
import { captureHistoryReport } from "@/lib/server/report-service";
type LinkedAnalysisInput = Awaited<ReturnType<typeof resolveAnalysisRecords>>;
type AttemptKey = ReturnType<typeof analysisAttemptKey>;

class AnalysisWriteError extends Error {
  constructor() {
    super("analysis_save_failed");
  }
}

function publicationError(error: unknown) {
  if (error instanceof AnalysisRequestConflict) return { error: error.message, status: 409, code: "conflict" as const };
  if (error instanceof AnalysisWriteError) return { error: error.message, status: 500, code: "database_error" as const };
  return mapProviderError(error);
}

export const runtime = "nodejs";
export const maxDuration = 60;

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function safeErrorMessage(err: unknown) {
  return err instanceof Error ? { name: err.name, message: err.message.slice(0, 180) } : { name: "Unknown", message: String(err).slice(0, 180) };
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
  fallbackRole: string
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

  return { content, companyName, role, resumeId, jdId, resumeText, jdText };
}

async function saveLinkedInputs(db: Prisma.TransactionClient, userId: string, linked: LinkedAnalysisInput) {
  const { content, companyName, role, resumeText, jdText } = linked;
  let { resumeId, jdId } = linked;

  if (!resumeId && resumeText.trim().length >= 10) {
    const resume = await db.resume.create({
      data: { title: "面试分析简历", content: resumeText, isDefault: true, userId },
      select: { id: true },
    });
    resumeId = resume.id;
  }
  if (!jdId && (jdText || content).trim().length >= 10) {
    const jd = await db.jobDescription.create({
      data: { company: companyName || "未知公司", position: role || "未知职位", content: (jdText || content).slice(0, 5000), userId },
      select: { id: true },
    });
    jdId = jd.id;
  }
  return { resumeId, jdId };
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

  const transport = request.headers.get("x-transport") || (request.headers.get("accept")?.includes("application/json") ? "json" : "sse");
  try {
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    const userId = await getRequestUserId(request);
    // 保留 paid 用户探测（guard 链路与迁移前一致；模型层级由 ai-runtime 显式决定）
    await getAiModelAccess(userId);
    const requestActionId = getRequestActionId(request, "analysis");
    const body = await request.json();
    const raw = body as Record<string, unknown>;
    const jobType = raw.jobType as JobType | undefined;
    const shouldSave = raw.saveToDb !== false;
    const locale = resolveRequestLocale(request, raw.locale as string | undefined);
    const attempt = analysisAttemptKey(userId, requestActionId, [
      shouldSave, jobType || "general", locale, raw.content, raw.resumeText, raw.resumeId, raw.jdId,
      raw.jdText || raw.jobDescription, raw.companyName || raw.company, raw.role || raw.position || raw.jdTitle,
    ]);
    const existingAttempt = await getAnalysisAttempt(attempt);
    if (existingAttempt?.status === "success") {
      if (transport === "sse") {
        return sseReplay({ saveStatus: "skipped", trainingTasksCreated: 0, ...(existingAttempt.data as Record<string, unknown>), type: "done" }, remainingHeaders(rateLimitResult.remaining));
      }
      return NextResponse.json(successResponse(existingAttempt.data), { headers: corsHeaders() });
    }
    if (existingAttempt?.status === "failed") {
      const error = existingAttempt.error || "analysis_validation_failed";
      if (transport === "sse") {
        return sseReplay({ type: "error", error, errorCode: error, code: "AI_PROVIDER_ERROR" }, remainingHeaders(rateLimitResult.remaining));
      }
      return NextResponse.json(errorResponse(error, "AI_OUTPUT_INVALID"), { status: 422, headers: corsHeaders() });
    }

    const linked = await resolveAnalysisRecords(
      userId, raw, String(raw.content || raw.resumeText || ""),
      String(raw.companyName || raw.company || ""), String(raw.role || raw.position || raw.jdTitle || ""),
    );
    const { content } = linked;
    if (content.trim().length < 20) {
      return NextResponse.json(errorResponse("input_too_short", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    if (content.length > MAX_ANALYSIS_CONTENT_CHARS) {
      return NextResponse.json({ success: false, error: "input_too_long", message: "输入内容过长，请精简后再试。", limit: MAX_ANALYSIS_CONTENT_CHARS, errorCode: "validation_error" }, { status: 400, headers: corsHeaders() });
    }

    const systemPrompt = `${getSystemPrompt(jobType || "general")}\n\n输出语言：${locale.startsWith("en") ? "English. All normal UI-facing analysis text must be in English." : "简体中文。所有普通用户可见分析文案必须使用中文。"}`;
    const aiRequestId = crypto.randomUUID();
    const publication = { userId, aiRequestId, linked, attempt, shouldSave, remaining: rateLimitResult.remaining, signal: request.signal };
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
        requireCompleteOutput: true,
      });
      return await handleJSONResponse(String(data ?? ""), systemPrompt, providerMetaFrom(meta, "analysis"), publication);
    }

    const { stream: aiStream, meta: streamMeta } = await runAIStream({
      taskType: "analysis",
      userId,
      requestId: aiRequestId,
      messages,
      modelTier: "flash",
      signal: request.signal,
      requireCompleteOutput: true,
    });
    const preflighted = await preflightFirstChunk(aiStream);
    return handleSSEStream(preflighted, providerMetaFrom(streamMeta, "analysis"), systemPrompt, publication);
  } catch (error) {
    const mapped = publicationError(error);
    logAnalyzeIssue("request_failed", { error: mapped.error, detail: safeErrorMessage(error) });
    if (transport === "sse" && (isOutputCompletionError(error) || mapped.code === "AI_STREAM_INTERRUPTED")) {
      return sseReplay({ type: "error", error: mapped.error, errorCode: mapped.error, code: mapped.code }, remainingHeaders(rateLimitResult.remaining));
    }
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

interface AnalysisPublication {
  userId: string;
  aiRequestId: string;
  signal: AbortSignal;
  linked: LinkedAnalysisInput;
  attempt: AttemptKey;
  shouldSave: boolean;
  remaining: number;
}

async function saveAnalysisToDb(db: Prisma.TransactionClient, data: AnalysisResultData, linked: LinkedAnalysisInput, userId: string) {
  const { content: transcript } = linked;
  const { resumeId, jdId } = await saveLinkedInputs(db, userId, linked);
  const { id: caseId } = await upsertPreparationCaseForAnalysis({ userId, resumeId, jdId }, db);
  const dims = data.dimensions;
  const analysis = await db.analysis.create({
    data: {
      overallScore: data.overallScore,
      logic: dims.logic,
      expression: dims.expression,
      professionalism: dims.professionalism,
      structure: dims.structure,
      depth: dims.depth,
      summary: String(data.summary || ""),
      transcript,
      nextBestAction: String(data.nextBestAction || ""),
      strengths: JSON.stringify(data.strengths || []),
      weaknesses: JSON.stringify(data.weaknesses || []),
      suggestions: JSON.stringify(data.suggestions || []),
      perQuestion: JSON.stringify(data.perQuestion || []),
      drillPlan: JSON.stringify(data.drillPlan || []),
      mockInterviewTopics: JSON.stringify(data.mockInterviewTopics || []),
      roleFitScore: data.roleFitSummary.fitScore,
      bestFitRoles: JSON.stringify(data.roleFitSummary.bestFitRoles),
      gapAnalysis: data.roleFitSummary.gapAnalysis,
      actionPlan: JSON.stringify(data.actionPlan),
      userId,
      resumeId: resumeId || undefined,
      jdId: jdId || undefined,
      caseId: caseId || undefined,
    },
  });


  const history = await db.historyRecord.create({
    data: {
      type: "analysis",
      title: `面试分析 - ${data.overallScore}分`,
      summary: String(data.summary || "").slice(0, 200),
      score: data.overallScore,
      detail: JSON.stringify(data),
      userId,
      analysisId: analysis.id,
    },
  });
  await markPreparationCaseAnalyzed(caseId, analysis.id, db);
  const trainingTasksCreated = await generateTrainingTasksFromAnalysis(userId, analysis.id, {
    weakDimensions: (["logic", "expression", "professionalism", "structure", "depth"] as const).filter((k) => dims[k] < 60),
    topLossReasons: data.weaknesses.slice(0, 5),
    drillPlan: data.drillPlan ?? [],
    dimensionScores: dims,
    caseId,
  }, db);
  return { dbId: analysis.id, caseId, saveStatus: "saved", historyId: history.id, trainingTasksCreated };
}

async function publishAnalysis(result: AnalysisResultData, providerMeta: ProviderMeta, repaired: boolean, publication: AnalysisPublication) {
  const { attempt, userId, linked, shouldSave, remaining } = publication;
  const payload = { result, remaining, ...(repaired ? { repaired: true } : {}), providerMeta };
  if (!attempt && !shouldSave) return payload;
  try {
    const committed = await commitAnalysisResult(attempt, async (db) => {
      if (!shouldSave) return { data: payload };
      const { historyId, ...saved } = await saveAnalysisToDb(db, result, linked, userId);
      return { data: { ...payload, ...saved }, historyId };
    });
    if (committed.historyId) void captureHistoryReport(userId, committed.historyId);
    return committed.data;
  } catch (error) {
    if (error instanceof AnalysisRequestConflict) throw error;
    throw new AnalysisWriteError();
  }
}

async function recordAnalysisFailureSafely(attempt: AttemptKey, error: string) {
  try {
    await recordAnalysisFailure(attempt, error);
  } catch {
    console.error("[analyze] could not record failed attempt");
  }
}

async function handleJSONResponse(
  raw: string,
  systemPrompt: string,
  providerMeta: ProviderMeta,
  publication: AnalysisPublication,
) {
  const content = publication.linked.content;
  const parsed = parseCompleteAnalysisJson(raw);
  const validation = AnalysisResultSchemaStrict.safeParse(parsed);
  const result = validation.success
    ? validation.data
    : parsed === null ? null : await repairWithFlash(systemPrompt, content, validation.error.issues.map(({path, message}) => path.join(".") + ": " + message), publication);

  if (!result) {
    const error = parsed === null ? "provider_invalid_json" : "analysis_normalize_failed";
    await recordAnalysisFailureSafely(publication.attempt, error);
    return NextResponse.json(errorResponse(error, "AI_OUTPUT_INVALID"), { status: 422, headers: corsHeaders() });
  }

  const data = await publishAnalysis(result, providerMeta, !validation.success, publication);
  return NextResponse.json(successResponse(data), { headers: corsHeaders() });
}

async function handleSSEStream(
  response: AsyncIterable<StreamChunk>,
  resolvedRoute: ProviderMeta,
  systemPrompt: string,
  publication: AnalysisPublication,
) {
  const { remaining, linked: { content }, attempt } = publication;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let fullContent = "";
      let finalEventSent = false;

      const enqueueError = async (error: string, code = "AI_PROVIDER_ERROR") => {
        finalEventSent = true;
        await recordAnalysisFailureSafely(attempt, error);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", error, errorCode: error, code, remaining })}\n\n`));
      };

      const enqueueDone = async (result: AnalysisResultData, repaired = false) => {
        const published = await publishAnalysis(result, resolvedRoute, repaired, publication);
        const donePayload = { saveStatus: "skipped", trainingTasksCreated: 0, ...published, type: "done" };
        finalEventSent = true;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(donePayload)}\n\n`));
      };

      try {
        for await (const chunk of response) {
          const delta = chunk.delta;
          if (delta) {
            fullContent += delta;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "delta", content: delta })}\n\n`));
          }
        }

        const parsed = parseCompleteAnalysisJson(fullContent);
        if (parsed === null) {
          await enqueueError("provider_invalid_json", "AI_OUTPUT_INVALID");
        } else {
          const validation = AnalysisResultSchemaStrict.safeParse(parsed);
          if (validation.success) {
            await enqueueDone(validation.data);
          } else {
            controller.enqueue(encoder.encode('data: {"type":"validating","message":"validating"}\n\n'));
            const repaired = await repairWithFlash(systemPrompt, content, validation.error.issues.map(({path, message}) => path.join(".") + ": " + message), publication);
            if (repaired) await enqueueDone(repaired, true);
            else await enqueueError("analysis_normalize_failed");
          }
        }
      } catch (err) {
        const mapped = publicationError(err);
        logAnalyzeIssue("stream_failed", { error: mapped.error, detail: safeErrorMessage(err) });
        if (!finalEventSent) {
          const errorPayload = { type: "error", error: mapped.error, errorCode: mapped.error, code: mapped.code };
          if (!(err instanceof AnalysisWriteError || err instanceof AnalysisRequestConflict || isOutputCompletionError(err))) {
            await recordAnalysisFailureSafely(attempt, errorPayload.error);
          }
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
  validationErrors: string[],
  { userId, aiRequestId, signal }: Pick<AnalysisPublication, "userId" | "aiRequestId" | "signal">,
): Promise<AnalysisResultData | null> {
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
      requireCompleteOutput: true,
      userId,
      requestId: aiRequestId,
      signal,
    });
    return data;
  } catch (err) {
    if (isOutputCompletionError(err)) throw err;
    logAnalyzeIssue(err instanceof AIError && err.code === "AI_OUTPUT_INVALID" ? "repair_validation_failed" : "repair_with_flash_failed", { detail: safeErrorMessage(err) });
    return null;
  }
}
