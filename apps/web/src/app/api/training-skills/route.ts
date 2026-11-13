import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { ensureSkillPracticeTask } from "@/lib/server/training-skill-service";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await getRequestUserId(request);
  const caseId = new URL(request.url).searchParams.get("caseId")?.trim();
  if (caseId && !await prisma.preparationCase.findFirst({ where: { id: caseId, userId }, select: { id: true } })) {
    return NextResponse.json(errorResponse("case_not_found", "not_found"), { status: 404, headers: corsHeaders() });
  }
  const state = await ensureSkillPracticeTask(userId, { caseId: caseId || undefined });
  return NextResponse.json(successResponse(state), { headers: corsHeaders() });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}
