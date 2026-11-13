import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getInterviewQuestionsPrompt, buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { runAI } from "@/lib/server/ai-runtime";
import { z } from "zod";
import type { JobType } from "@/lib/types";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { assertGlobalAiEnabled } from "@/lib/server/ai-guard";

const generateQuestionsSchema = z.object({
  jdText: z.string().min(20).max(50000),
  jobType: z.string().max(50).optional(),
  jdId: z.string().max(100).optional(),
});

interface QuestionInput {
  category: string;
  question: string;
  intent: string;
  answerFramework: string;
  followUpDirections: string[];
  hints: string[];
  scoringCriteria: Record<string, string>;
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(
      errorResponse("rate_limited", "rate_limited"),
      { status: 429, headers: { ...corsHeaders(), "Retry-After": String(Math.ceil((rateLimitResult.resetAt - Date.now()) / 1000)) } }
    );
  }

  try {
    const userId = await getRequestUserId(request);
    const aiDisabled = await assertGlobalAiEnabled(corsHeaders());
    if (aiDisabled) return aiDisabled;
    const body = await request.json();
    const parsed = generateQuestionsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(errorResponse("invalid_input", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const { jdText, jobType, jdId } = parsed.data;

    const systemPrompt = getInterviewQuestionsPrompt((jobType as JobType) || "general");

    const completion = await runAI<string>({
      taskType: "question_gen",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "flash",
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: buildDataUserMessage({
            instruction: "请基于以下 JD 生成面试题，严格按系统提示的 JSON 结构输出。",
            data: [{ label: "job_description", content: jdText }],
          }),
        },
      ],
    });

    const raw = completion.data;
    let questions: QuestionInput[];

    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        questions = parsed;
      } else if (parsed.questions && Array.isArray(parsed.questions)) {
        questions = parsed.questions;
      } else {
        const arrayMatch = raw.match(/\[[\s\S]*\]/);
        if (arrayMatch) {
          questions = JSON.parse(arrayMatch[0]);
        } else {
          return NextResponse.json(errorResponse("invalid_response_format", "model_error"), { status: 422, headers: corsHeaders() });
        }
      }
    } catch {
      const arrayMatch = raw.match(/\[[\s\S]*\]/);
      if (arrayMatch) {
        try {
          questions = JSON.parse(arrayMatch[0]);
        } catch {
          return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
        }
      } else {
        return NextResponse.json(errorResponse("parse_failed", "model_error"), { status: 422, headers: corsHeaders() });
      }
    }

    const validQuestions = questions.filter(
      (q) =>
        q.category &&
        q.question &&
        q.intent &&
        q.answerFramework &&
        Array.isArray(q.followUpDirections) &&
        Array.isArray(q.hints) &&
        q.scoringCriteria
    );

    if (validQuestions.length === 0) {
      return NextResponse.json(errorResponse("no_valid_questions", "model_error"), { status: 422, headers: corsHeaders() });
    }

    const savedQuestions = await Promise.all(
      validQuestions.map((q) =>
        prisma.interviewQuestion.create({
          data: {
            category: String(q.category),
            question: String(q.question),
            intent: String(q.intent),
            answerFramework: String(q.answerFramework),
            followUpDirs: JSON.stringify(q.followUpDirections || []),
            hints: JSON.stringify(q.hints || []),
            scoringCriteria: JSON.stringify(q.scoringCriteria || {}),
            userId,
            jdId: jdId || undefined,
          },
        })
      )
    );

    return NextResponse.json(successResponse({
      questions: savedQuestions.map((q) => ({
        id: q.id,
        category: q.category,
        question: q.question,
        intent: q.intent,
        answerFramework: q.answerFramework,
        followUpDirections: JSON.parse(q.followUpDirs),
        hints: JSON.parse(q.hints),
        scoringCriteria: JSON.parse(q.scoringCriteria),
      })),
      remaining: rateLimitResult.remaining,
      providerMeta: { providerId: completion.meta.providerId, model: completion.meta.model, modelTier: completion.meta.modelTier, isFallback: completion.meta.fallbackUsed, routeReason: `${completion.meta.modelTier}_for_question_gen` },
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Generate questions error:", err);
    if (err instanceof AIError) {
      // 迁移前语义保持：未配置 → 503 apiKeyMissing；超时 → 504 timeout；其余模型错误统一 502 model_error
      if (err.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("apiKeyMissing", "model_error"), { status: 503, headers: corsHeaders() });
      }
      if (err.code === "AI_TIMEOUT") {
        return NextResponse.json(errorResponse("timeout", "model_error"), { status: 504, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(err.code, "model_error"), { status: httpStatusFor(err.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
