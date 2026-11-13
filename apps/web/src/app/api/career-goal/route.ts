import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getCareerGoal, upsertCareerGoal } from "@/lib/server/career-goal-service";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const goal = await getCareerGoal(userId);
    return NextResponse.json(successResponse({ careerGoal: goal }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Career goal GET error:", err);
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function PUT(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const targetRole = typeof body?.targetRole === "string" ? body.targetRole.trim() : "";
    if (!targetRole) {
      return NextResponse.json(errorResponse("career_goal_role_required", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const goal = await upsertCareerGoal(userId, {
      targetRole,
      targetCompany: typeof body?.targetCompany === "string" ? body.targetCompany : "",
      targetIndustry: typeof body?.targetIndustry === "string" ? body.targetIndustry : "",
      deadline: typeof body?.deadline === "string" && body.deadline ? body.deadline : null,
      status: typeof body?.status === "string" ? body.status : undefined,
    });
    return NextResponse.json(successResponse({ careerGoal: goal }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Career goal PUT error:", err);
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
