import createMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifySessionToken } from "./lib/server/auth-service";


const intlMiddleware = createMiddleware(routing);

const PUBLIC_API_PREFIXES = [
  "/api/health",
  "/api/setup",
  "/api/config",
];

function isPublicApi(pathname: string): boolean {
  return PUBLIC_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function localAccessDenied(error = "desktop_access_denied") {
  return NextResponse.json(
    { success: false, data: null, error, errorCode: "forbidden" },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * 桌面模式启动凭证：仅接受本机 Host、同源 Origin 和 Electron 注入的启动令牌。
 * 普通浏览器没有令牌，无法访问页面或 API。
 */
function isLocalRequest(request: NextRequest): boolean {
  const authority = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(request.headers.get("host") ?? "");
  if (!authority) return false;
  const port = Number(authority[2] ?? "80");
  if (port > 65535) return false;
  if (process.env.MIANJINGBAO_DESKTOP_MODE === "1") {
    const runtimePort = process.env.PORT ?? "";
    if (!/^[1-9]\d{0,4}$/.test(runtimePort) || Number(runtimePort) > 65535 || Number(runtimePort) !== port) return false;
  }

  const origin = request.headers.get("origin");
  // Standalone Next 可将 nextUrl 归一为 localhost；同源边界只依赖原始 Host 和本机 HTTP。
  return origin === null || origin === new URL(`http://${authority[0]}`).origin;
}

function checkDesktopAccess(request: NextRequest): NextResponse | null {
  if (process.env.MIANJINGBAO_DESKTOP_MODE !== "1") return null;
  if (!isLocalRequest(request)) return localAccessDenied();

  const expected = process.env.MIANJINGBAO_DESKTOP_TOKEN ?? "";
  const provided = request.headers.get("x-mianjingbao-desktop-token") ?? "";
  if (!expected || provided !== expected) {
    return localAccessDenied();
  }
  return null;
}

export default async function middleware(request: NextRequest) {
  const desktopDenied = checkDesktopAccess(request);
  if (desktopDenied) return desktopDenied;
  if (process.env.NODE_ENV === "development" && !isLocalRequest(request)) return localAccessDenied("local_access_denied");

  const { pathname } = request.nextUrl;
  if (pathname.startsWith("/api/")) {
    if (isPublicApi(pathname)) {
      return NextResponse.next();
    }

    // 贡献者本地调试入口：npm run dev 不再要求登录；生产/桌面仍强制身份。
    if (process.env.NODE_ENV === "development") {
      return NextResponse.next();
    }

    // 桌面模式：进程凭证已在 checkDesktopAccess 校验通过，身份由路由内的
    // getRequestUserId 解析为持久化的本地所有者。
    if (process.env.MIANJINGBAO_DESKTOP_MODE === "1") {
      return NextResponse.next();
    }

    // 身份唯一事实源：有效 user session（purpose=user，HMAC）才放行业务 API；
    // 吊销检查在 getRequestUserId 逐请求执行。admin 区域额外接受 admin session。
    const cookieHeader = request.headers.get("cookie") || "";
    const sessionToken = cookieHeader.match(/(?:^|;\s*)mianjingbao_session=([^;]*)/)?.[1];
    const sessionUserId = sessionToken ? await verifySessionToken(sessionToken) : null;
    if (sessionUserId) {
      return NextResponse.next();
    }

    return NextResponse.json({ success: false, data: null, error: "unauthorized", errorCode: "unauthorized" }, { status: 401 });
  }

  return intlMiddleware(request);
}

export const config = {
  // Next 构建要求 matcher 为静态字符串；测试从 middleware-matcher 读取同一值。
  matcher: ["/((?!_next/static|_next/image|_next/data|favicon\\.ico|manifest\\.json|manifest\\.webmanifest|sw\\.js|(?!api/).*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|json|txt|xml|woff2?|ttf|otf|eot)$).*)"],
};
