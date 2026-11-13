import { NextResponse } from "next/server";
import { corsHeaders } from "../../../../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

/** 更新作战步骤状态（done / skipped），并重算计划完成度。 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; stepId: string }> }) {
  try {
    const { id, stepId } = await params;
    const userId = await getRequestUserId(request);
    const body = await request.json().catch(() => null);
    const status = String(body?.status ?? "");
    if (status !== "done" && status !== "skipped") {
      return NextResponse.json(errorResponse("invalid_status", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const mission = await prisma.mission.findFirst({ where: { id, userId } });
    if (!mission) {
      return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    const step = await prisma.missionStep.findFirst({ where: { id: stepId, missionId: id } });
    if (!step) {
      return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers: corsHeaders() });
    }
    if (step.status === status) {
      return NextResponse.json(errorResponse("no_change", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    await prisma.missionStep.update({ where: { id: stepId }, data: { status } });

    const steps = await prisma.missionStep.findMany({ where: { missionId: id } });
    const doneCount = steps.filter((s) => s.status === "done").length;
    const completion = steps.length > 0 ? Math.round((doneCount / steps.length) * 100) : 0;
    const nextStatus = steps.length > 0 && doneCount === steps.length ? "completed" : "active";
    await prisma.mission.update({ where: { id }, data: { completion, status: nextStatus } });

    return NextResponse.json(successResponse({ completion, status: nextStatus }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Mission step update error:", err);
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
