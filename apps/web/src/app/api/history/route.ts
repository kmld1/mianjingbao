import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function encodeCursor(record: { createdAt: Date; id: string }) {
  return Buffer.from(JSON.stringify([record.createdAt.toISOString(), record.id])).toString("base64url");
}

function decodeCursor(cursor: string | null) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return null;
    const createdAt = new Date(parsed[0]);
    if (Number.isNaN(createdAt.getTime()) || !parsed[1]) return null;
    return { createdAt, id: parsed[1] };
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const params = new URL(request.url).searchParams;
    const limit = Math.max(1, Math.min(Number(params.get("limit") ?? "50") || 50, 100));
    const cursor = decodeCursor(params.get("cursor"));
    const recordId = params.get("id")?.trim();
    const records = await prisma.historyRecord.findMany({
      where: recordId
        ? { userId, id: recordId }
        : cursor
        ? {
            userId,
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: recordId ? 1 : limit + 1,
      select: {
        id: true,
        createdAt: true,
        type: true,
        title: true,
        summary: true,
        score: true,
        analysis: {
          select: {
            id: true, overallScore: true, logic: true, expression: true, professionalism: true,
            structure: true, depth: true, summary: true, strengths: true, weaknesses: true,
            drillPlan: true, nextBestAction: true, jdMatchScore: true,
          },
        },
      },
    });
    const hasMore = records.length > limit;
    const page = hasMore ? records.slice(0, limit) : records;

    const result = page.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      type: r.type,
      title: r.title,
      summary: r.summary,
      score: r.score,
      analysis: r.analysis
        ? {
            id: r.analysis.id,
            overallScore: r.analysis.overallScore,
            logic: r.analysis.logic,
            expression: r.analysis.expression,
            professionalism: r.analysis.professionalism,
            structure: r.analysis.structure,
            depth: r.analysis.depth,
            summary: r.analysis.summary,
            strengths: r.analysis.strengths,
            weaknesses: r.analysis.weaknesses,
            nextBestAction: r.analysis.nextBestAction,
            drillPlan: r.analysis.drillPlan,
            jdMatchScore: r.analysis.jdMatchScore,
          }
        : null,
    }));

    return NextResponse.json(successResponse({
      records: result,
      nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Get history error:", err);
    return NextResponse.json(errorResponse("fetch_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const userId = await getRequestUserId(request);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json(errorResponse("id_required", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    await prisma.historyRecord.deleteMany({
      where: { id, userId },
    });

    return NextResponse.json(successResponse({ success: true }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Delete history error:", err);
    return NextResponse.json(errorResponse("delete_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
