import { NextRequest, NextResponse } from "next/server";

export function corsHeaders() {
  // 桌面窗口与本地服务同源；桌面模式不再向任意来源开放 CORS。
  const desktopMode = process.env.MIANJINGBAO_DESKTOP_MODE === "1";
  return {
    ...(desktopMode ? {} : { "Access-Control-Allow-Origin": "*" }),
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json; charset=utf-8",
  };
}

export function handleCors(req: NextRequest) {
  if (req.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders() });
  }
  return null;
}
