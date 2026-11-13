import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { MIDDLEWARE_MATCHER } from "./lib/middleware-matcher";

vi.mock("next-intl/middleware", () => ({ default: () => vi.fn() }));

function matches(pathname: string): boolean {
  return new RegExp(`^${MIDDLEWARE_MATCHER}$`).test(pathname);
}

const DESKTOP_TOKEN = "desktop-test-token";

function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://127.0.0.1:3210${path}`, { headers });
}

describe("desktop access guard", () => {
  beforeEach(() => {
    vi.stubEnv("PORT", "3210");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("not active outside desktop mode", async () => {
    const { default: middleware } = await import("./proxy");
    const response = await middleware(request("/api/config"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("the no-login dev server rejects nonlocal Host and foreign Origin", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { default: middleware } = await import("./proxy");
    expect((await middleware(request("/api/history", { host: "192.168.1.10:3210" }))).status).toBe(403);
    expect((await middleware(request("/api/history", { host: "127.0.0.1:3210", origin: "https://example.invalid" }))).status).toBe(403);
    expect((await middleware(request("/api/history", { host: "127.0.0.1:3210" }))).headers.get("x-middleware-next")).toBe("1");
  });

  test("desktop mode rejects a request without the launch token", async () => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
    const { default: middleware } = await import("./proxy");
    const response = await middleware(request("/api/config", { host: "127.0.0.1:3210" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "desktop_access_denied" });
  });

  test("desktop mode accepts the launch token from the local origin", async () => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
    const { default: middleware } = await import("./proxy");
    const response = await middleware(request("/api/config", {
      host: "127.0.0.1:3210",
      "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test.each(["127.0.0.1", "localhost", "[::1]"])(
    "desktop writes use the raw %s Host when Next normalizes the request URL",
    async (hostname) => {
      vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
      vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
      const { default: middleware } = await import("./proxy");
      const response = await middleware(new NextRequest("http://localhost:3210/api/desktop/drafts", {
        method: "PUT",
        headers: {
          host: `${hostname}:3210`,
          origin: `http://${hostname}:3210`,
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
          "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
        },
      }));
      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-next")).toBe("1");
    },
  );

  test("desktop mode rejects a normalized URL origin that differs from raw Host", async () => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
    const { default: middleware } = await import("./proxy");
    const response = await middleware(new NextRequest("http://localhost:3210/api/desktop/drafts", {
      method: "PUT",
      headers: {
        host: "127.0.0.1:3210",
        origin: "http://localhost:3210",
        "x-forwarded-host": "localhost:3210",
        "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
      },
    }));
    expect(response.status).toBe(403);
  });

  test.each(["127.0.0.1:3211", "localhost", "127.0.0.1:3210@evil.example", "127.0.0.1:3210/path"])(
    "desktop mode rejects invalid or non-listening Host %s despite forwarded headers",
    async (host) => {
      vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
      vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
      const { default: middleware } = await import("./proxy");
      const response = await middleware(request("/api/desktop/drafts", {
        host,
        "x-forwarded-host": "127.0.0.1:3210",
        "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
      }));
      expect(response.status).toBe(403);
    },
  );

  test.each(["", "0", "65536", "3210invalid"])("desktop mode fails closed with invalid runtime PORT %s", async (port) => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
    vi.stubEnv("PORT", port);
    const { default: middleware } = await import("./proxy");
    expect((await middleware(request("/api/config", {
      host: "127.0.0.1:3210",
      "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
    }))).status).toBe(403);
  });

  test("desktop mode rejects a different origin even with the launch token", async () => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
    const { default: middleware } = await import("./proxy");
    const response = await middleware(request("/api/config", {
      host: "127.0.0.1:3210",
      origin: "http://evil.example",
      "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
    }));
    expect(response.status).toBe(403);
  });

  test("desktop mode rejects a non-local Host", async () => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
    const { default: middleware } = await import("./proxy");
    const response = await middleware(new NextRequest("http://evil.example/api/config", {
      headers: {
        host: "evil.example",
        "x-mianjingbao-desktop-token": DESKTOP_TOKEN,
      },
    }));
    expect(response.status).toBe(403);
  });
});

describe("middleware matcher excludes static assets and keeps pages and api", () => {
  test("static assets never hit the locale middleware", () => {
    expect(matches("/_next/static/chunks/foo.js")).toBe(false);
    expect(matches("/_next/static/css/app.css")).toBe(false);
    expect(matches("/_next/image")).toBe(false);
    expect(matches("/_next/data/build-id/en/dashboard.json")).toBe(false);
    expect(matches("/favicon.ico")).toBe(false);
    expect(matches("/icon-192.png")).toBe(false);
    expect(matches("/manifest.webmanifest")).toBe(false);
  });

  test("api routes keep middleware protection, including dotted variants", () => {
    expect(matches("/api/resume")).toBe(true);
    expect(matches("/api/health")).toBe(true);
    expect(matches("/api/setup/status")).toBe(true);
    expect(matches("/api/insights/v1.summary")).toBe(true);
    expect(matches("/api/config.json/data")).toBe(true);
  });

  test("page routes keep locale handling", () => {
    expect(matches("/zh-CN/dashboard")).toBe(true);
    expect(matches("/dashboard")).toBe(true);
    expect(matches("/")).toBe(true);
  });
});
