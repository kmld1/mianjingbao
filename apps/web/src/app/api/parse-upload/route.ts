import { NextResponse } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { parseUploadedFile, UploadParseError } from "@/lib/server/upload-parser";
import { corsHeaders } from "../cors";
import { MAX_UPLOAD_BYTES, UPLOAD_MESSAGES } from "@/lib/upload-constants";
import { withRateLimit } from "@/lib/api-middleware";

export const runtime = "nodejs";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export const POST = withRateLimit(10, 60000)(async (request: Request) => {
  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
      return NextResponse.json(errorResponse(UPLOAD_MESSAGES.tooLarge, "validation_error"), { status: 413, headers: corsHeaders() });
    }

    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      return NextResponse.json(errorResponse("请使用 multipart/form-data 上传文件。", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(errorResponse("未找到上传文件", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const parsed = await parseUploadedFile(file);
    return NextResponse.json(successResponse(parsed), { headers: corsHeaders() });
  } catch (error) {
    if (error instanceof UploadParseError) {
      return NextResponse.json(errorResponse(error.message, "validation_error"), { status: error.status, headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("文件读取失败，请复制文本粘贴后继续。", "internal_error"), { status: 500, headers: corsHeaders() });
  }
});
