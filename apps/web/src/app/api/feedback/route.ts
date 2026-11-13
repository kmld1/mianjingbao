import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { z } from "zod";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { withRateLimit } from "@/lib/api-middleware";
import { getRequestUserId } from "@/lib/server/auth-service";

const DEFAULT_APP_VERSION = "0.1.0";

const feedbackSchema = z.object({
  understood: z.boolean().optional(),
  useful: z.boolean().optional(),
  continueUse: z.boolean().optional(),
  bestFeature: z.string().max(100).optional(),
  worstFeature: z.string().max(100).optional(),
  comment: z.string().max(2000).optional(),
  category: z.string().max(50).optional(),
  content: z.string().max(2000).optional(),
  sourcePage: z.string().max(300).optional(),
  version: z.string().max(50).optional(),
});

function getSourcePage(request: Request, sourcePage?: string) {
  if (sourcePage) return sourcePage;
  const referer = request.headers.get("referer");
  if (!referer) return "";
  try {
    const url = new URL(referer);
    return `${url.pathname}${url.search}`;
  } catch {
    return "";
  }
}

function parseUserMeta(raw?: string | null) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function getAppVersion(version?: string) {
  return version || process.env.RELEASE_VERSION || process.env.NEXT_PUBLIC_APP_VERSION || process.env.npm_package_version || DEFAULT_APP_VERSION;
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export const POST = withRateLimit(10, 60000)(async (request: Request) => {
  try {
    const body = await request.json();
    const parsed = feedbackSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(errorResponse("invalid_input", "validation_error"), { status: 400, headers: corsHeaders() });
    }
    const data = parsed.data;
    const userId = await getRequestUserId(request);
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { meta: true } });
    const meta = parseUserMeta(user?.meta);
    await prisma.feedbackRecord.create({
      data: {
        understood: data.understood ?? false,
        useful: data.useful ?? false,
        continueUse: data.continueUse ?? false,
        bestFeature: data.bestFeature ?? "",
        worstFeature: data.worstFeature ?? "",
        comment: data.comment ?? data.content ?? "",
        status: "open",
        severity: "medium",
        sourcePage: getSourcePage(request, data.sourcePage),
        grayCode: typeof meta.grayCode === "string" ? meta.grayCode : "",
        version: getAppVersion(data.version),
        userId,
      },
    });
    return NextResponse.json(successResponse({ success: true }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Feedback error:", err);
    return NextResponse.json(errorResponse("feedback_failed", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
