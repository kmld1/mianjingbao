import { describe, expect, test } from "vitest";
import { classifyProvidersResponse } from "./providers-response";

describe("settings providers response classification", () => {
  test("401/403 must never map to not-configured", () => {
    expect(classifyProvidersResponse(401, null)).toBe("auth_required");
    expect(classifyProvidersResponse(403, null)).toBe("auth_required");
    // 即使 body 里恰好没有 providers，401 也是 auth_required
    expect(classifyProvidersResponse(401, { success: true, data: { providers: [] } })).toBe("auth_required");
  });

  test("200 with providers → ok; 200 empty → not_configured", () => {
    expect(classifyProvidersResponse(200, { success: true, data: { providers: [{ id: "deepseek" }] } })).toBe("ok");
    expect(classifyProvidersResponse(200, { success: true, data: { providers: [] } })).toBe("not_configured");
  });

  test("non-auth failures are error, not not-configured", () => {
    expect(classifyProvidersResponse(500, null)).toBe("error");
    expect(classifyProvidersResponse(200, { success: false })).toBe("error");
    expect(classifyProvidersResponse(200, null)).toBe("error");
  });
});
