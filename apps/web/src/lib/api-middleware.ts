import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-contract";
import { AuthRequiredError, verifySessionToken } from "@/lib/server/auth-service";
import { AIError, httpStatusFor } from "@mianjingbao/ai";
import { isSessionRevoked } from "@/lib/server/session-service";

type ApiHandler = (request: Request, parsedBody?: Record<string, unknown>) => Promise<NextResponse | Response>;
type MiddlewareWrapper = (handler: ApiHandler) => ApiHandler;

export function withAuth(): MiddlewareWrapper {
  return (handler: ApiHandler) => async (request: Request) => {
    // dev 保留便利模式：直接放行（开发体验不变）
    if (process.env.NODE_ENV === "development") {
      return handler(request);
    }

    // 要求有效的用户会话：签名 session cookie 且未被吊销。
    // x-user-id header 可由任意客户端伪造，不作为身份凭证；匿名 cookie 不满足「已登录用户」语义。
    const cookieHeader = request.headers.get("cookie") || "";
    const sessionMatch = cookieHeader.match(/(?:^|;\s*)mianjingbao_session=([^;]*)/);
    const sessionId = sessionMatch?.[1];

    const sessionUserId = await verifySessionToken(sessionId);
    if (!sessionUserId || (sessionId && (await isSessionRevoked(sessionId)))) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401 });
    }

    return handler(request);
  };
}

export function withValidation(
  schema: Record<string, "string" | "number" | "boolean">
): MiddlewareWrapper {
  return (handler: ApiHandler) => async (request: Request, parsedBody?: Record<string, unknown>) => {
    try {
      const body = parsedBody ?? await request.json();
      const missingFields: string[] = [];

      for (const [key, type] of Object.entries(schema)) {
        if (body[key] === undefined || body[key] === null) {
          missingFields.push(key);
        } else if (type === "string" && typeof body[key] !== "string") {
          missingFields.push(key);
        } else if (type === "number" && typeof body[key] !== "number") {
          missingFields.push(key);
        } else if (type === "boolean" && typeof body[key] !== "boolean") {
          missingFields.push(key);
        }
      }

      if (missingFields.length > 0) {
        return NextResponse.json(
          errorResponse(`missing fields: ${missingFields.join(", ")}`, "validation_error"),
          { status: 400 }
        );
      }

      return handler(request, body);
    } catch {
      return NextResponse.json(errorResponse("missing fields", "validation_error"), { status: 400 });
    }
  };
}

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function withRateLimit(
  maxRequests = 100,
  windowMs = 60000
): MiddlewareWrapper {
  return (handler: ApiHandler) => async (request: Request) => {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      "unknown";

    const now = Date.now();
    const record = rateLimitStore.get(ip);

    if (!record || now > record.resetAt) {
      rateLimitStore.set(ip, { count: 1, resetAt: now + windowMs });
    } else {
      record.count++;
      if (record.count > maxRequests) {
        return NextResponse.json(errorResponse("rate limited", "rate_limited"), { status: 429 });
      }
    }

    return handler(request);
  };
}

export function withErrorHandler(): MiddlewareWrapper {
  return (handler: ApiHandler) => async (request: Request) => {
    try {
      return await handler(request);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401 });
      }
      if (err instanceof AIError) {
        return NextResponse.json(errorResponse(err.message, err.code as never), { status: httpStatusFor(err.code) });
      }
      console.error("API Error:", err);
      return NextResponse.json(errorResponse(String(err), "internal_error"), { status: 500 });
    }
  };
}

export function compose(...middlewares: MiddlewareWrapper[]): MiddlewareWrapper {
  return (handler: ApiHandler) => {
    return middlewares.reduceRight((acc, middleware) => middleware(acc), handler);
  };
}
