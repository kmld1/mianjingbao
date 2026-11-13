import { NextResponse } from "next/server";
import { corsHeaders } from "../cors";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import {
  AnalysisDrillValidationError,
  listAnalysisDrills,
  saveAnalysisDrill,
  type AnalysisDrillInput,
} from "@/lib/server/analysis-drill-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await getRequestUserId(request);
  const analysisId = new URL(request.url).searchParams.get("analysisId")?.trim() || "";
  try {
    return NextResponse.json(
      successResponse({ results: await listAnalysisDrills(userId, analysisId) }),
      { headers: corsHeaders() },
    );
  } catch (error) {
    if (error instanceof AnalysisDrillValidationError) {
      return NextResponse.json(errorResponse(error.message, "validation_error"), { status: 400, headers: corsHeaders() });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  const userId = await getRequestUserId(request);
  const body = (await request.json().catch(() => null)) as (AnalysisDrillInput & { mode?: unknown }) | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json(errorResponse("invalid drill payload", "validation_error"), { status: 400, headers: corsHeaders() });
  }
  if (body.mode !== undefined && body.mode !== "fill-missing") {
    return NextResponse.json(errorResponse("invalid drill payload", "validation_error"), { status: 400, headers: corsHeaders() });
  }
  try {
    const results = await saveAnalysisDrill(userId, body, { onlyIfMissing: body.mode === "fill-missing" });
    return NextResponse.json(successResponse({ results }), { headers: corsHeaders() });
  } catch (error) {
    if (error instanceof AnalysisDrillValidationError) {
      return NextResponse.json(errorResponse(error.message, "validation_error"), { status: 400, headers: corsHeaders() });
    }
    throw error;
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}