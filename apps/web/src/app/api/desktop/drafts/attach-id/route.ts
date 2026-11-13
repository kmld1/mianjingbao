import { NextResponse } from "next/server";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import {
  DraftValidationError,
  attachJdId,
  attachResumeId,
} from "@/lib/server/draft-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function POST(request: Request) {
  const userId = await getRequestUserId(request);
  const body = await request.json().catch(() => null);
  if (!isObject(body) ||
      (body.kind !== "resume" && body.kind !== "jd") ||
      typeof body.id !== "string" ||
      typeof body.expectedText !== "string") {
    return NextResponse.json(errorResponse("invalid draft id payload", "validation_error"), { status: 400 });
  }
  try {
    const result = body.kind === "resume"
      ? await attachResumeId(userId, body.id, body.expectedText)
      : await attachJdId(userId, body.id, body.expectedText);
    return NextResponse.json(successResponse(result));
  } catch (error) {
    if (error instanceof DraftValidationError) {
      return NextResponse.json(errorResponse(error.message, "validation_error"), { status: 400 });
    }
    throw error;
  }
}