import { useCallback, useEffect, useRef, useState } from "react";
import { resolveAIErrorMessageKey } from "@/lib/ai-error-messages";

export interface AnalysisStreamMeta {
  dbId?: string;
  caseId?: string;
}

interface UseSSEAnalysisOptions {
  onSuccess: (result: Record<string, unknown>, meta?: AnalysisStreamMeta) => void;
  onError: (errorKey: string) => void;
  onStreamDelta?: (text: string) => void;
  endpoint?: string;
}

function errorCodeToKey(code: string): string {
  // 安全解析：白名单归一，未知码 → serviceError，绝不透传给 next-intl
  return resolveAIErrorMessageKey(code);
}

export function useSSEAnalysis({ onSuccess, onError, onStreamDelta, endpoint }: UseSSEAnalysisOptions) {
  const [analyzing, setAnalyzing] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const abortControllerRef = useRef<AbortController | null>(null);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bufferRef = useRef("");

  const clearStreamTimer = useCallback(() => {
    if (throttleTimerRef.current !== null) clearTimeout(throttleTimerRef.current);
    throttleTimerRef.current = null;
  }, []);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    clearStreamTimer();
  }, [clearStreamTimer]);

  const analyze = useCallback(async (contentOrBody: string | Record<string, string>, jobType?: string) => {
    let body: Record<string, string>;

    if (typeof contentOrBody === "string") {
      if (!contentOrBody.trim()) {
        onError("inputRequired");
        return;
      }
      body = { content: contentOrBody, jobType: jobType || "general" };
    } else {
      body = contentOrBody;
    }

    abortControllerRef.current?.abort();
    clearStreamTimer();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setAnalyzing(true);
    setStreamingText("");
    bufferRef.current = "";

    try {
      const url = endpoint || "/api/analyze";
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "include",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      if (res.status === 429) {
        onError("rateLimited");
        return;
      }

      if (!res.ok) {
        try {
          const errData = await res.json();
          if (controller.signal.aborted) return;
          const key = errorCodeToKey(errData.errorCode || errData.error || "analysisFailed");
          onError(key);
        } catch {
          if (!controller.signal.aborted) onError("analysisFailed");
        }
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        onError("streamReadError");
        return;
      }

      const decoder = new TextDecoder();
      let sseBuffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) return;
        if (done) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split("\n");
        sseBuffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6);
            if (data === "[DONE]") continue;

            try {
              const parsed = JSON.parse(data);
              if (parsed.type === "delta") {
                bufferRef.current += parsed.content;
                if (!throttleTimerRef.current) {
                  const currentText = bufferRef.current;
                  setStreamingText(currentText);
                  onStreamDelta?.(currentText);
                  throttleTimerRef.current = setTimeout(() => {
                    throttleTimerRef.current = null;
                    if (abortControllerRef.current !== controller) return;
                    setStreamingText(bufferRef.current);
                    onStreamDelta?.(bufferRef.current);
                  }, 100);
                }
              } else if (parsed.type === "done") {
                clearStreamTimer();
                setStreamingText("");
                onSuccess(parsed.result || parsed, {
                  dbId: typeof parsed.dbId === "string" ? parsed.dbId : undefined,
                  caseId: typeof parsed.caseId === "string" ? parsed.caseId.trim() || undefined : undefined,
                });
              } else if (parsed.type === "error") {
                clearStreamTimer();
                const key = errorCodeToKey(parsed.errorCode || parsed.error || "serviceError");
                onError(key);
                setStreamingText("");
              }
            } catch {}
          }
        }
      }

      setStreamingText("");
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      onError("networkError");
    } finally {
      if (abortControllerRef.current === controller) {
        clearStreamTimer();
        setAnalyzing(false);
        abortControllerRef.current = null;
      }
    }
  }, [onSuccess, onError, onStreamDelta, endpoint, clearStreamTimer]);

  const cancel = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    clearStreamTimer();
    bufferRef.current = "";
    setAnalyzing(false);
    setStreamingText("");
  }, [clearStreamTimer]);

  return { analyzing, streamingText, analyze, cancel };
}
