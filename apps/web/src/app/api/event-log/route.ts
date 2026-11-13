import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { z } from "zod";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";

const eventLogSchema = z.object({
  event: z.string().min(1).max(100),
  meta: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = eventLogSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(errorResponse("invalid_input", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const userId = await getRequestUserId(request);
    await prisma.eventLog.create({
      data: {
        event: parsed.data.event,
        meta: parsed.data.meta ? JSON.stringify(parsed.data.meta) : "{}",
        userId,
      },
    });
    return NextResponse.json(successResponse({ success: true }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Event log error:", err);
    return NextResponse.json(errorResponse("event_log_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
