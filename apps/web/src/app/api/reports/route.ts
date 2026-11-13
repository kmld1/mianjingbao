import { NextResponse } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { AuthRequiredError, getRequestUserId } from "@/lib/server/auth-service";
import {
  listReportPage, backfillMissingReports, readReport, saveReport, renameReport, deleteReport, regenerateReport, ReportError,
} from "@/lib/server/report-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

function failure(error: unknown) {
  if (error instanceof AuthRequiredError) return NextResponse.json(errorResponse("auth_required", "unauthorized"), { status: 401, headers });
  if (error instanceof ReportError) return NextResponse.json(errorResponse(error.code, error.code === "report_conflict" ? "conflict" : "validation_error"), {
    status: error.code === "report_conflict" ? 409 : error.code === "report_too_large" ? 413 : 422, headers,
  });
  console.error("[reports] report_operation_failed");
  return NextResponse.json(errorResponse("report_unavailable", "internal_error"), { status: 500, headers });
}

async function body(request: Request) {
  const raw = await request.text();
  if (Buffer.byteLength(raw) > 3 * 1024 * 1024) throw new ReportError("report_too_large");
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  return parsed && typeof parsed === "object" ? parsed : {};
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    if (!id) {
      const limit = Number(params.get("limit") ?? "100");
      const kind = params.get("kind");
      return NextResponse.json(successResponse(await listReportPage(userId, {
        limit: Number.isFinite(limit) ? limit : 100,
        cursor: params.get("cursor") ?? undefined,
        kind: kind === "interview" || kind === "training" || kind === "history" ? kind : undefined,
        search: params.get("search") ?? undefined,
        deletedCursor: params.get("deletedCursor") ?? undefined,
        deletedOnly: params.get("deletedOnly") === "1",
      })), { headers });
    }
    const report = await readReport(userId, id);
    if (!report) return NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers });
    if (params.get("download") === "1") return new Response(report.markdown, {
      headers: { ...headers, "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${report.fileName}"`, "X-Content-Type-Options": "nosniff" },
    });
    return NextResponse.json(successResponse(report), { headers });
  } catch (error) { return failure(error); }
}

/** 分批修复升级前缺档或失败的捕获；只读列表不等待它，也不触发模型请求。 */
export async function POST(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const payload = await body(request);
    if (payload.action !== "backfill") return NextResponse.json(errorResponse("invalid_report_action", "validation_error"), { status: 400, headers });
    return NextResponse.json(successResponse(await backfillMissingReports(userId, { restart: payload.restart === true })), { headers });
  } catch (error) { return failure(error); }
}

export async function PUT(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const payload = await body(request);
    if (typeof payload.id !== "string" || typeof payload.markdown !== "string" || typeof payload.revision !== "string") {
      return NextResponse.json(errorResponse("invalid_report", "validation_error"), { status: 400, headers });
    }
    const report = await saveReport(userId, payload.id, payload.markdown, payload.revision);
    return report ? NextResponse.json(successResponse(report), { headers })
      : NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers });
  } catch (error) { return failure(error); }
}

/** 重命名、删除和显式重建；删除只清文档，不撤回训练记忆。 */
export async function PATCH(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const payload = await body(request);
    if (typeof payload.id !== "string" || typeof payload.action !== "string") {
      return NextResponse.json(errorResponse("invalid_report", "validation_error"), { status: 400, headers });
    }
    if (payload.action === "rename") {
      if (typeof payload.title !== "string" || typeof payload.revision !== "string") {
        return NextResponse.json(errorResponse("invalid_report", "validation_error"), { status: 400, headers });
      }
      const report = await renameReport(userId, payload.id, payload.title, payload.revision);
      return report ? NextResponse.json(successResponse(report), { headers })
        : NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers });
    }
    if (payload.action === "delete") {
      if (typeof payload.revision !== "string" || !payload.revision) return NextResponse.json(errorResponse("invalid_report", "validation_error"), { status: 400, headers });
      const report = await deleteReport(userId, payload.id, payload.revision);
      return report ? NextResponse.json(successResponse({ deleted: true, id: report.id }), { headers })
        : NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers });
    }
    if (payload.action === "regenerate") {
      const regenerated = await regenerateReport(userId, payload.id);
      if (!regenerated) return NextResponse.json(errorResponse("report_source_missing", "not_found"), { status: 404, headers });
      const report = await readReport(userId, regenerated.id);
      return report ? NextResponse.json(successResponse(report), { headers })
        : NextResponse.json(errorResponse("not_found", "not_found"), { status: 404, headers });
    }
    return NextResponse.json(errorResponse("invalid_report_action", "validation_error"), { status: 400, headers });
  } catch (error) { return failure(error); }
}
