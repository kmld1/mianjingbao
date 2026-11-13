import { NextResponse } from "next/server";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import {
  DraftValidationError,
  clearDrafts,
  getDrafts,
  mergeDrafts,
  type DesktopDraftPatch,
  type InterviewDraft,
  type JdDraft,
} from "@/lib/server/draft-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePatch(body: unknown): DesktopDraftPatch | null {
  if (!isObject(body)) return null;
  const input = body;
  const patch: DesktopDraftPatch = {};

  if (input.resumeText !== undefined) {
    if (typeof input.resumeText !== "string") return null;
    patch.resumeText = input.resumeText;
  }
  if (input.resumeId !== undefined) {
    if (typeof input.resumeId !== "string") return null;
    patch.resumeId = input.resumeId;
  }
  if (input.jd !== undefined) {
    if (!input.jd || typeof input.jd !== "object" || Array.isArray(input.jd)) return null;
    const jd = input.jd as Record<string, unknown>;
    const parsed: JdDraft = {};
    for (const key of ["company", "position", "location", "category", "content"] as const) {
      if (jd[key] !== undefined) {
        if (typeof jd[key] !== "string") return null;
        parsed[key] = jd[key] as string;
      }
    }
    patch.jd = parsed;
  }
  if (input.jdId !== undefined) {
    if (typeof input.jdId !== "string") return null;
    patch.jdId = input.jdId;
  }
  if (input.mockInterview !== undefined) {
    if (input.mockInterview === null) {
      patch.mockInterview = null;
    } else if (typeof input.mockInterview !== "object") {
      return null;
    } else {
      const session = input.mockInterview as Record<string, unknown>;
      if (typeof session.sessionId !== "string" || !session.sessionId) return null;
      if (session.caseId !== undefined && typeof session.caseId !== "string") return null;
      patch.mockInterview = {
        sessionId: session.sessionId,
        ...(typeof session.caseId === "string" ? { caseId: session.caseId } : {}),
      };
    }
  }
  if (input.theme !== undefined) {
    if (typeof input.theme !== "string" || !["system", "light", "dark"].includes(input.theme)) return null;
    patch.theme = input.theme;
  }
  if (input.trainingAnswers !== undefined) {
    if (!isObject(input.trainingAnswers)) return null;
    const entries: Array<[string, string | null]> = [];
    for (const [id, answer] of Object.entries(input.trainingAnswers)) {
      if (!/^[\w-]{1,128}$/.test(id) || (answer !== null && typeof answer !== "string")) return null;
      entries.push([id, answer]);
    }
    patch.trainingAnswers = Object.fromEntries(entries);
  }
  if (input.mockInterviews !== undefined) {
    if (!isObject(input.mockInterviews)) return null;
    const entries: Array<[string, InterviewDraft | null]> = [];
    for (const [key, draft] of Object.entries(input.mockInterviews)) {
      if (!/^(standalone|case:[\w-]{1,128})$/.test(key)) return null;
      if (draft === null) {
        entries.push([key, null]);
        continue;
      }
      if (!isObject(draft) || typeof draft.sessionId !== "string" || !/^[\w-]{1,128}$/.test(draft.sessionId)) return null;
      const { sessionId, answer, round } = draft;
      if (answer === undefined && round === undefined) {
        entries.push([key, { sessionId }]);
        continue;
      }
      if (typeof answer !== "string" || typeof round !== "number" || !Number.isSafeInteger(round) || round < 0) return null;
      entries.push([key, { sessionId, answer, round }]);
    }
    patch.mockInterviews = Object.fromEntries(entries);
  }
  return patch;
}

export async function GET(request: Request) {
  const userId = await getRequestUserId(request);
  return NextResponse.json(successResponse(await getDrafts(userId)));
}

export async function PUT(request: Request) {
  const userId = await getRequestUserId(request);
  const body = await request.json().catch(() => null);
  const patch = parsePatch(body);
  if (!patch || !isObject(body) || (body.mode !== undefined && body.mode !== "fill-missing")) {
    return NextResponse.json(errorResponse("invalid draft payload", "validation_error"), { status: 400 });
  }
  try {
    return NextResponse.json(successResponse(await mergeDrafts(userId, patch, { onlyIfMissing: body.mode === "fill-missing" })));
  } catch (err) {
    if (err instanceof DraftValidationError) {
      return NextResponse.json(errorResponse(err.message, "validation_error"), { status: 400 });
    }
    throw err;
  }
}

export async function DELETE(request: Request) {
  const userId = await getRequestUserId(request);
  await clearDrafts(userId);
  return NextResponse.json(successResponse({ cleared: true }));
}
