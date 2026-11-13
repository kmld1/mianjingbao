import type { ApiResponse } from "./api-contract";
import type {
  AnalysisResult,
  StoredAnalysis,
  JDBreakdown,
  RoleGapReport,
  StarStory,
  WeakPointReport,
  CompanyProfile,
  CompanyStyleDebrief,
  AgentTrace,
} from "./types";

const DEFAULT_TIMEOUT = 10000;



async function request<T>(
  path: string,
  options?: RequestInit & { timeout?: number }
): Promise<ApiResponse<T>> {
  const timeout = options?.timeout ?? DEFAULT_TIMEOUT;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const res = await fetch(path, {
      ...options,
      credentials: "include",
      headers: { ...headers, ...(options?.headers as Record<string, string>) },
      signal: controller.signal,
    });

    const data = await res.json();

    if (data && typeof data === "object" && "success" in data && "meta" in data) {
      return data as ApiResponse<T>;
    }

    return {
      success: res.ok,
      data: res.ok ? data : null,
      error: res.ok ? null : data?.error ?? `http_${res.status}`,
      errorCode: res.ok ? null : (data?.error ?? `http_${res.status}`),
      meta: {
        version: "v1",
        timestamp: Date.now(),
        requestId: `local_${Date.now()}`,
      },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return {
        success: false,
        data: null,
        error: "请求超时",
        errorCode: "timeout",
        meta: { version: "v1", timestamp: Date.now(), requestId: `local_${Date.now()}` },
      };
    }
    return {
      success: false,
      data: null,
      error: err instanceof Error ? err.message : String(err),
      errorCode: "internal_error",
      meta: { version: "v1", timestamp: Date.now(), requestId: `local_${Date.now()}` },
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 副作用请求统一入口：同一用户 action 复用同一 key（重试不重复扣），新 action 新 key。 */
export function createMutation(options?: { base?: RequestInit }): {
  key: string;
  mutate<T>(path: string, init?: RequestInit & { timeout?: number }): Promise<ApiResponse<T>>;
} {
  const key = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return {
    key,
    mutate<T>(path: string, init?: RequestInit & { timeout?: number }) {
      const headers: Record<string, string> = {
        "x-idempotency-key": key,
        ...((init?.headers as Record<string, string>) ?? {}),
      };
      return request<T>(path, {
        ...(options?.base ?? {}),
        ...init,
        method: init?.method ?? "POST",
        headers,
      });
    },
  };
}

export const api = {
  analysis: {
    submit: (data: Record<string, unknown>) =>
      request<AnalysisResult>("/api/analyze", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    history: () => request<StoredAnalysis[]>("/api/history"),
  },

  ai: {
    mockInterview: (data: Record<string, unknown>) =>
      request<AnalysisResult>("/api/mock-interview", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    generateQuestions: (data: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/generate-questions", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    actionPlan: (data: Record<string, unknown>) =>
      request<AnalysisResult>("/api/action-plan", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    jd: (data: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/jd", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    jdBreakdown: (data: Record<string, unknown>) =>
      request<JDBreakdown>("/api/jd-breakdown", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    resume: (data: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/resume", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    matchAnalysis: (data: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/match-analysis", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    roleGap: (data: Record<string, unknown>) =>
      request<RoleGapReport>("/api/role-gap", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    starStories: (data: Record<string, unknown>) =>
      request<StarStory[]>("/api/star-stories", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    weakPoints: (data: Record<string, unknown>) =>
      request<WeakPointReport>("/api/weak-points", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    rejectionDebrief: (data: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/rejection-debrief", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    companyStyle: (data: Record<string, unknown>) =>
      request<CompanyProfile>("/api/company-style", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    companyDebrief: (data: Record<string, unknown>) =>
      request<CompanyStyleDebrief>("/api/company-debrief", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    orchestrate: (data: Record<string, unknown>) =>
      request<AnalysisResult & { agentTrace: AgentTrace[]; orchestratorSummary: string }>("/api/orchestrate", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    },

  tracking: {
    eventLog: (event: string, meta?: Record<string, string | number>) =>
      request<{ success: boolean }>("/api/event-log", {
        method: "POST",
        body: JSON.stringify({ event, meta }),
      }),
  },
};
