export interface ApiResponse<T = unknown> {
  success: boolean;
  data: T | null;
  error: string | null;
  errorCode: string | null;
  meta: {
    version: string;
    timestamp: number;
    requestId: string;
  };
}

export interface PaginatedResponse<T = unknown> extends ApiResponse<T[]> {
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    hasMore: boolean;
  };
}

export type ErrorCode =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "validation_error"
  | "quota_exceeded"
  | "payment_required"
  | "rate_limited"
  | "internal_error"
  | "model_error"
  | "AI_NOT_CONFIGURED"
  | "AI_PROVIDER_UNREACHABLE"
  | "AI_AUTH_FAILED"
  | "AI_MODEL_NOT_FOUND"
  | "AI_TIMEOUT"
  | "AI_OUTPUT_INVALID"
  | "AI_OUTPUT_TRUNCATED"
  | "AI_OUTPUT_INCOMPLETE"
  | "AI_RATE_LIMIT"
  | "AI_PROVIDER_ERROR"
  | "AI_ABORTED"
  | "AI_STREAM_INTERRUPTED"
  | "model_fallback"
  | "database_error"
  | "quota_error"
  | "conflict"
  | "edition_not_available"
  | "AI_NOT_CONFIGURED"
  | "AI_PROVIDER_UNREACHABLE"
  | "AI_AUTH_FAILED"
  | "AI_MODEL_NOT_FOUND"
  | "AI_TIMEOUT"
  | "AI_OUTPUT_INVALID"
  | "AI_OUTPUT_TRUNCATED"
  | "AI_OUTPUT_INCOMPLETE"
  | "AI_RATE_LIMIT"
  | "AI_PROVIDER_ERROR"
  | "AI_ABORTED"
  | "AI_STREAM_INTERRUPTED";

let requestCounter = 0;

export function successResponse<T>(data: T): ApiResponse<T> {
  return {
    success: true,
    data,
    error: null,
    errorCode: null,
    meta: {
      version: "v1",
      timestamp: Date.now(),
      requestId: `req_${Date.now()}_${++requestCounter}`,
    },
  };
}

export function errorResponse(error: string, errorCode: ErrorCode): ApiResponse<null> {
  return {
    success: false,
    data: null,
    error,
    errorCode,
    meta: {
      version: "v1",
      timestamp: Date.now(),
      requestId: `req_${Date.now()}_${++requestCounter}`,
    },
  };
}

export function paginatedResponse<T>(data: T[], page: number, pageSize: number, total: number): PaginatedResponse<T> {
  return {
    success: true,
    data,
    error: null,
    errorCode: null,
    meta: {
      version: "v1",
      timestamp: Date.now(),
      requestId: `req_${Date.now()}_${++requestCounter}`,
    },
    pagination: {
      page,
      pageSize,
      total,
      hasMore: page * pageSize < total,
    },
  };
}
