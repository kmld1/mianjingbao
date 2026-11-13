import { NextResponse } from "next/server";
import { successResponse } from "@/lib/api-contract";
import { getAppConfig } from "@/lib/server/config-service";
import { corsHeaders } from "../cors";

export const dynamic = "force-dynamic";

export async function GET() {
  const features = await getAppConfig("feature.public", {});
  return NextResponse.json(successResponse({ features }), { headers: corsHeaders() });
}
