import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { z } from "zod";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";

const jdSchema = z.object({
  company: z.string().max(200).optional(),
  position: z.string().max(200).optional(),
  location: z.string().max(200).optional(),
  category: z.string().max(100).optional(),
  content: z.string().min(10).max(50000),
});

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const body = await request.json();
    const parsed = jdSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(errorResponse("invalid_input", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const data = parsed.data;

    const jd = await prisma.jobDescription.create({
      data: {
        company: data.company || "未知公司",
        position: data.position || "未知职位",
        location: data.location || "",
        category: data.category || "general",
        content: data.content,
        userId,
      },
    });

    return NextResponse.json(successResponse({ jd }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Create JD error:", err);
    return NextResponse.json(errorResponse("create_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const jds = await prisma.jobDescription.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return NextResponse.json(successResponse({ jds }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Get JDs error:", err);
    return NextResponse.json(errorResponse("fetch_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
