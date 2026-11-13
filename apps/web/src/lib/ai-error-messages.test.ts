import { describe, expect, test } from "vitest";
import { AI_ERROR_MESSAGE_KEYS, resolveAIErrorMessageKey } from "./ai-error-messages";

describe("safe AI error resolver (MISSING_MESSAGE 回归保护)", () => {
  test("all canonical AI error codes map to known message keys", () => {
    const canonical = [
      "AI_NOT_CONFIGURED",
      "AI_PROVIDER_UNREACHABLE",
      "AI_AUTH_FAILED",
      "AI_MODEL_NOT_FOUND",
      "AI_TIMEOUT",
      "AI_OUTPUT_INVALID",
      "AI_RATE_LIMIT",
      "AI_PROVIDER_ERROR",
      "AI_ABORTED",
      "AI_STREAM_INTERRUPTED",
    ];
    for (const code of canonical) {
      expect(resolveAIErrorMessageKey(code), code).not.toBe(code);
      expect(resolveAIErrorMessageKey(code)).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
    }
    expect(resolveAIErrorMessageKey("AI_MODEL_NOT_FOUND")).toBe("modelNotFound");
    expect(resolveAIErrorMessageKey("AI_OUTPUT_INVALID")).toBe("parseFailed");
    expect(resolveAIErrorMessageKey("AI_AUTH_FAILED")).toBe("authFailed");
  });

  test("legacy model_error normalizes to generic provider message, never passes through", () => {
    expect(resolveAIErrorMessageKey("model_error")).toBe("serviceError");
    expect(resolveAIErrorMessageKey("provider_unknown_error")).toBe("serviceError");
    expect(resolveAIErrorMessageKey("apiKeyMissing")).toBe("apiKeyMissing");
  });

  test("unknown codes fall back to serviceError (no MISSING_MESSAGE possible)", () => {
    expect(resolveAIErrorMessageKey("SOME_FUTURE_CODE")).toBe("serviceError");
    expect(resolveAIErrorMessageKey("DeepSeek-Internal-Code")).toBe("serviceError");
    expect(resolveAIErrorMessageKey("")).toBe("serviceError");
    expect(resolveAIErrorMessageKey(null)).toBe("serviceError");
    expect(resolveAIErrorMessageKey(undefined)).toBe("serviceError");
  });

  test("every key the resolver can emit exists in both locale error namespaces", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = path.resolve(import.meta.dirname, "../messages");
    for (const lang of ["zh-CN", "en"]) {
      const messages = JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), "utf8"));
      const errors = messages.errors ?? {};
      for (const key of AI_ERROR_MESSAGE_KEYS) {
        expect(errors[key], `${lang} errors.${key}`).toBeTruthy();
      }
    }
  });
});
