import { describe, expect, test } from "vitest";
import { shouldUseSecureCookie } from "./cookie-policy";

describe("shouldUseSecureCookie", () => {
  test("https requests get secure cookies", () => {
    expect(shouldUseSecureCookie(new Request("https://mianjingbao.example/api/x"))).toBe(true);
  });

  test("http localhost production must NOT set secure (browsers reject secure over http)", () => {
    expect(shouldUseSecureCookie(new Request("http://localhost:3000/api/x"))).toBe(false);
    expect(shouldUseSecureCookie(new Request("http://127.0.0.1:3000/api/x"))).toBe(false);
  });

  test("http lan self-host stays usable without secure", () => {
    expect(shouldUseSecureCookie(new Request("http://192.168.2.66:3000/api/x"))).toBe(false);
  });

  test("trusts an explicit https x-forwarded-proto behind a reverse proxy", () => {
    const request = new Request("http://localhost:3000/api/x", {
      headers: { "x-forwarded-proto": "https" },
    });
    expect(shouldUseSecureCookie(request)).toBe(true);
  });

  test("treats forwarded http as non-secure", () => {
    const request = new Request("https://example/api/x", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(shouldUseSecureCookie(request)).toBe(false);
  });
});
