import type { Prisma } from "@/generated/prisma/client";
import { NextResponse } from "next/server";
import { AIError, getMatchAnalysisPrompt, httpStatusFor, isOutputCompletionError, type ChatMessage, type StreamChunk } from "@mianjingbao/ai";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  MatchAnalysisResultSchema,
  buildRepairPrompt,
  parseCompleteAnalysisJson,
  type MatchAnalysisResultData,
} from "@/lib/schemas";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { runAI, runAIStream, type RunMeta } from "@/lib/server/ai-runtime";
import type { JobType, ProviderMeta } from "@/lib/types";
import { errorResponse } from "@/lib/api-contract";
import { getRequestActionId } from "@/lib/server/request-attempt-service";
import { AnalysisRequestConflict, analysisAttemptKey, commitAnalysisResult, getAnalysisAttempt } from "@/lib/server/analysis-attempt-service";
import { getRequestUserId } from "@/lib/server/auth-service";
import { assertGlobalAiEnabled, getAiModelAccess } from "@/lib/server/ai-guard";
import { generateTrainingTasksFromAnalysis } from "@/lib/server/training-task-service";
import { isSmokeTestRequest } from "@/lib/server/smoke-test-guard";
import { MAX_RESUME_TEXT_CHARS, MAX_JD_TEXT_CHARS, MAX_MATCH_TOTAL_CHARS } from "@/lib/server/ai-cost-limits";
import { markPreparationCaseAnalyzed, upsertPreparationCaseForAnalysis } from "@/lib/server/preparation-case-service";
import { captureHistoryReport } from "@/lib/server/report-service";

type MatchInput = Awaited<ReturnType<typeof resolveMatchInput>>;
type AttemptKey = ReturnType<typeof analysisAttemptKey>;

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
    const { resumeText, jdText } = match;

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

    const attempt = analysisAttemptKey(userId, getRequestActionId(request, "match_analysis"), [
      jobType || "general", raw.resumeText, raw.jdText ?? raw.jobDescription, raw.resumeId, raw.jdId,
      raw.companyName ?? raw.company, raw.role ?? raw.position ?? raw.jdTitle,
    ], "match_analysis");
    const replay = await getAnalysisAttempt(attempt);
    if (replay?.status === "success") {
      const events = "data: " + JSON.stringify(replay.data) + "\n\ndata: [DONE]\n\n";
      return new Response(events, { headers: streamHeaders(rateLimitResult.remaining) });
    }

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
      requireCompleteOutput: true,
    });
    const preflighted = await preflightFirstChunk(aiStream);
    return handleSSEStream(preflighted, providerMetaFrom(meta, "match_analysis"), systemPrompt, userMessage, transcript, rateLimitResult.remaining, match, userId, attempt, aiRequestId, request.signal);
  } catch (err) {
    if (err instanceof AnalysisRequestConflict) {
      return NextResponse.json(errorResponse(err.message, "conflict"), { status: 409, headers: corsHeaders() });
    }
    console.error("Match analysis error:", err instanceof AIError ? err.code : "internal_error");
    if (isOutputCompletionError(err) || (err instanceof AIError && err.code === "AI_STREAM_INTERRUPTED")) {
      const event = { type: "error", error: err.code, errorCode: err.code, code: err.code };
      return new Response("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n", {
        headers: streamHeaders(rateLimitResult.remaining),
      });
    }
    if (err instanceof AIError) {
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

async function saveMatchAnalysisToDb(
  db: Prisma.TransactionClient,
  data: MatchAnalysisResultData,
  transcript: string,
  userId: string,
  input: MatchInput,
) {
  const { resumeText, jdText, companyName, role } = input;
  const resumeId = input.resumeId ?? (await db.resume.create({
    data: { title: "岗位匹配简历", content: resumeText, isDefault: true, userId },
    select: { id: true },
  })).id;
  const jdId = input.jdId ?? (await db.jobDescription.create({
    data: { company: companyName || "未知公司", position: role || "未知职位", content: jdText, userId },
    select: { id: true },
  })).id;
  const dims = data.dimensions;
  const { id: caseId } = await upsertPreparationCaseForAnalysis({ userId, resumeId, jdId, company: companyName, role }, db);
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
      resumeHighlights: JSON.stringify(data.resumeHighlights || []),
      resumeWeaknesses: JSON.stringify(data.resumeWeaknesses || []),
      jdMatchScore: data.jdMatchScore,
      jdFitPoints: JSON.stringify(data.jdFitPoints || []),
      riskPoints: JSON.stringify(data.riskPoints || []),
      userId,
      resumeId: resumeId || undefined,
      jdId: jdId || undefined,
      caseId: caseId || undefined,
    },
  });


  const history = await db.historyRecord.create({
    data: {
      type: "match_analysis",
      title: `匹配度分析 - ${data.jdMatchScore}分`,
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
    topLossReasons: data.weaknesses.map(String),
    drillPlan: data.drillPlan ?? [],
    dimensionScores: dims,
    caseId,
  }, db);

  return { dbId: analysis.id, caseId, historyId: history.id, saveStatus: "saved", trainingTasksCreated };
}

async function handleSSEStream(
  response: AsyncIterable<StreamChunk>,
  resolvedRoute: ProviderMeta,
  systemPrompt: string,
  userMessage: string,
  transcript: string,
  remaining: number,
  input: MatchInput,
  userId: string,
  attempt: AttemptKey,
  aiRequestId: string,
  signal: AbortSignal,
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let fullContent = "";
      const sendEvent = (event: Record<string, unknown>) => controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));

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
          sendEvent({ type: "error", error: "parse_failed", remaining });
          return;
        }

        const validation = MatchAnalysisResultSchema.safeParse(parsed);
        let result: MatchAnalysisResultData | null;
        if (validation.success) {
          result = validation.data;
        } else {
          sendEvent({ type: "validating", message: "validating" });
          const issues = validation.error.issues.map(({ path, message }) => path.join(".") + ": " + message);
          result = await repairWithFlash(systemPrompt, userMessage, issues, { userId, requestId: aiRequestId, signal });
        }
        if (!result) {
          sendEvent({ type: "error", error: "parse_failed", code: "AI_OUTPUT_INVALID", remaining });
          return;
        }
        try {
          const validResult = result;
          const committed = await commitAnalysisResult(attempt, async (db) => {
            const { historyId, ...saved } = await saveMatchAnalysisToDb(db, validResult, transcript, userId, input);
            return {
              data: {
                type: "done", result: validResult, remaining, ...saved, providerMeta: resolvedRoute,
                ...(!validation.success ? { repaired: true } : {}),
              },
              historyId,
            };
          });
          if (committed.historyId) void captureHistoryReport(userId, committed.historyId);
          sendEvent(committed.data);
        } catch (error) {
          if (error instanceof AnalysisRequestConflict) {
            sendEvent({ type: "error", error: error.message, code: "conflict", remaining });
          } else {
            console.error("[match-analysis] analysis_save_failed");
            sendEvent({ type: "error", error: "analysis_save_failed", code: "database_error", remaining });
          }
        }
      } catch (err) {
        console.error("Match analysis stream error:", err instanceof AIError ? err.code : "internal_error");
        if (isOutputCompletionError(err) || (err instanceof AIError && err.code === "AI_STREAM_INTERRUPTED")) {
          sendEvent({ type: "error", error: err.code, errorCode: err.code, code: err.code, remaining });
        } else {
          sendEvent({ type: "error", error: "service_error" });
        }
      } finally {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });

  return new Response(stream, { headers: streamHeaders(remaining) });
}

function streamHeaders(remaining: number) {
  return {
    ...corsHeaders(),
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-RateLimit-Remaining": String(remaining),
  };
}

async function repairWithFlash(
  originalSystemPrompt: string,
  content: string,
  validationErrors: string[],
  request: { userId: string; requestId: string; signal: AbortSignal },
): Promise<MatchAnalysisResultData | null> {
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
      schema: MatchAnalysisResultSchema,
      maxRepairRounds: 1,
      requireCompleteOutput: true,
      ...request,
    });
    return data;
  } catch (err) {
    if (isOutputCompletionError(err)) throw err;
    console.error("Match analysis repair with flash failed:", err instanceof AIError ? err.code : "internal_error");
    return null;
  }
}
