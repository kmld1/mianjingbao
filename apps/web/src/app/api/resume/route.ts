import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { z } from "zod";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";

const resumeSchema = z.object({
  title: z.string().max(200).optional(),
  content: z.string().min(10).max(50000),
  isDefault: z.boolean().optional(),
});

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const body = await request.json();
    const parsed = resumeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(errorResponse("invalid_input", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const data = parsed.data;

    const resume = await prisma.resume.create({
      data: {
        title: data.title || "未命名简历",
        content: data.content,
        isDefault: data.isDefault ?? true,
        userId,
      },
    });

    return NextResponse.json(successResponse({ resume }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Create resume error:", err);
    return NextResponse.json(errorResponse("create_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const resumes = await prisma.resume.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return NextResponse.json(successResponse({ resumes }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Get resumes error:", err);
    return NextResponse.json(errorResponse("fetch_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
