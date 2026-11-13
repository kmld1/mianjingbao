import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { listSkillMemory, updateSkillMemory } from "@/lib/server/training-skill-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTIONS = new Set(["correct", "exclude", "pause", "restore", "delete"]);

export async function GET(request: Request) {
  const userId = await getRequestUserId(request);
  const caseId = new URL(request.url).searchParams.get("caseId")?.trim();
  return NextResponse.json(
    successResponse({ observations: await listSkillMemory(userId, { caseId: caseId || undefined }) }),
    { headers: corsHeaders() },
  );
}

export async function PATCH(request: Request) {
  const userId = await getRequestUserId(request);
  const body = (await request.json().catch(() => null)) as {
    id?: string;
    action?: string;
    evidence?: string;
    nextAction?: string;
    userNote?: string;
  } | null;
  if (!body?.id || !body.action || !ACTIONS.has(body.action)) {
    return NextResponse.json(errorResponse("invalid memory action", "validation_error"), { status: 400, headers: corsHeaders() });
  }
  const updated = await updateSkillMemory(
    userId,
    body.id,
    body.action as "correct" | "exclude" | "pause" | "restore" | "delete",
    { evidence: body.evidence, nextAction: body.nextAction, userNote: body.userNote },
  );
  if (!updated && body.action !== "delete") {
    return NextResponse.json(errorResponse("observation not found", "not_found"), { status: 404, headers: corsHeaders() });
  }
  return NextResponse.json(successResponse({ observation: updated, deleted: body.action === "delete" }), { headers: corsHeaders() });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}