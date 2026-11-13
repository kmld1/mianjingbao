import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

let prisma: PrismaClient;
let tempDbUrl: string;
let keyDir: string;
let server: http.Server;
let port: number;
const DESKTOP_TOKEN = "providers-local-desktop-token";

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("t311");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
  vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
  keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-key-"));
  fs.writeFileSync(path.join(keyDir, "secrets.key"), crypto.getRandomValues(new Uint8Array(32)));
  vi.stubEnv("MIANJINGBAO_SECRET_KEY_FILE", path.join(keyDir, "secrets.key"));
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  await prisma.user.create({ data: { id: "local_owner", name: "本机用户" } });
  await prisma.appConfig.create({ data: { key: "system.localUser", value: JSON.stringify("local_owner"), category: "system" } });

  server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url?.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "fake-model" }, { id: "fake-model-2" }] }));
    } else if (req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
  vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
  vi.stubEnv("MIANJINGBAO_SECRET_KEY_FILE", path.join(keyDir, "secrets.key"));
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

function ownerRequest(url: string, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  headers.set("x-mianjingbao-desktop-token", DESKTOP_TOKEN);
  return new Request(`http://localhost${url}`, { ...init, headers });
}

describe("setup providers api", () => {
  test("rejects mutations without the local owner credential", async () => {
    const { GET, PUT } = await import("./route");
    const unauthed = await GET(new Request("http://localhost/api/setup/providers"));
    expect(unauthed.status).toBe(401);
    const put = await PUT(
      new Request("http://localhost/api/setup/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providers: [] }),
      })
    );
    expect(put.status).toBe(401);
  });

  test("an old bootstrap token cannot authorize local settings", async () => {
    const legacyDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-legacy-setup-token-"));
    const legacyFile = path.join(legacyDirectory, "setup-token");
    fs.writeFileSync(legacyFile, "old-bootstrap-credential");
    vi.stubEnv("MIANJINGBAO_SETUP_TOKEN_FILE", legacyFile);
    const { GET, PUT } = await import("./route");
    const headers = { "x-mianjingbao-setup-token": "old-bootstrap-credential" };
    expect((await GET(new Request("http://localhost/api/setup/providers", { headers }))).status).toBe(401);
    expect((await PUT(new Request("http://localhost/api/setup/providers", {
      method: "PUT", headers, body: JSON.stringify({ providers: [] }),
    }))).status).toBe(401);
  });

  test("saves providers with encrypted keys and returns masked config", async () => {
    const { PUT, GET } = await import("./route");
    const put = await PUT(
      ownerRequest("/api/setup/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providers: [
            { id: "my-ollama", name: "我的 Ollama", type: "ollama", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "qwen2.5:7b", apiKey: "sk-very-secret-key" },
          ],
          policy: { mode: "hybrid", activeProviderId: "my-ollama", fallback: [] },
          confirmCloud: true,
        }),
      })
    );
    expect(put.status).toBe(200);
    const putBody = await put.json();
    const masked = putBody.data.providers[0];
    expect(masked.apiKey).toBeUndefined();
    expect(masked.apiKeyMasked).toBe("sk-********-key");

    const stored = await prisma.appConfig.findUnique({ where: { key: "secrets.ai.my-ollama" } });
    expect(stored).not.toBeNull();
    expect(stored!.value).not.toContain("sk-very-secret-key");

    const get = await GET(ownerRequest("/api/setup/providers"));
    expect(get.status).toBe(200);
    const getBody = await get.json();
    expect(getBody.data.policy.mode).toBe("hybrid");
    expect(JSON.stringify(getBody)).not.toContain("sk-very-secret-key");
  });

  test("keeps credentials for edits on the same origin and clears them when the origin changes", async () => {
    const { PUT } = await import("./route");
    const provider = { id: "editable", type: "ollama", baseURL: `http://127.0.0.1:${port}/v1`, model: "m" };
    const save = (baseURL: string, apiKey?: string) => PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({ providers: [{ ...provider, baseURL, apiKey }] }),
    }));
    const credential = () => prisma.appConfig.findUnique({ where: { key: "secrets.ai.editable" } });

    expect((await save(provider.baseURL, "dummy-old-key")).status).toBe(200);
    expect(await credential()).not.toBeNull();
    expect((await save(`http://localhost:${port}/new-api`)).status).toBe(200);
    expect(await credential()).not.toBeNull();
    expect((await save("http://127.0.0.1:1/v1")).status).toBe(200);
    expect(await credential()).toBeNull();
  });

  test("rejects invalid modes and requires explicit confirmation before enabling cloud access", async () => {
    const { PUT } = await import("./route");
    const save = (mode: string) => PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({ providers: [], policy: { mode } }),
    }));
    await prisma.appConfig.upsert({
      where: { key: "ai.policy" },
      update: { value: JSON.stringify({ mode: "local_only", fallback: [] }) },
      create: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", fallback: [] }) },
    });
    expect((await save("invalid")).status).toBe(400);
    expect((await save("hybrid")).status).toBe(403);
  });

  test("rejects invalid base urls at save time", async () => {
    const { PUT } = await import("./route");
    const put = await PUT(
      ownerRequest("/api/setup/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providers: [{ id: "bad", type: "openai-compatible", baseURL: "javascript:alert(1)", model: "m" }] }),
      })
    );
    expect(put.status).toBe(400);
  });

  test("test-ai exercises the chat transport for a reachable provider", async () => {
    const { POST } = await import("../test-ai/route");
    const res = await POST(
      ownerRequest("/api/setup/test-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "candidate", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.ok).toBe(true);
    expect(body.data.model).toBe("fake-model");
  });

  test("test-ai returns classified errors without leaking keys", async () => {
    const { POST } = await import("../test-ai/route");
    const res = await POST(
      ownerRequest("/api/setup/test-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "openai-compatible", networkScope: "local", baseURL: "http://127.0.0.1:1/v1", model: "m", apiKey: "sk-secret-abc" }),
      })
    );
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.errorCode).toBe("AI_PROVIDER_UNREACHABLE");
    expect(JSON.stringify(body)).not.toContain("sk-secret-abc");
  });

  test("custom endpoints must declare local or cloud scope", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({
        providers: [{ id: "custom-no-scope", type: "openai-compatible", baseURL: "https://example.com/v1", model: "m" }],
      }),
    }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("本地或云端");
  });

  test("a public URL labeled local is rejected with a correction", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({
        providers: [{
          id: "mislabeled",
          type: "openai-compatible",
          networkScope: "local",
          baseURL: "https://api.deepseek.com/v1",
          model: "m",
        }],
      }),
    }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("私有网络");
  });

  test("effective runtime does not claim an unauthorized cloud provider is in use", async () => {
    await prisma.appConfig.upsert({
      where: { key: "ai.providers" },
      update: {
        value: JSON.stringify([
          { id: "cloud-saved", type: "openai", networkScope: "cloud", baseURL: "https://api.openai.com/v1", model: "gpt-5.6-terra" },
          { id: "local-saved", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
        ]),
      },
      create: {
        key: "ai.providers",
        category: "ai",
        value: JSON.stringify([
          { id: "cloud-saved", type: "openai", networkScope: "cloud", baseURL: "https://api.openai.com/v1", model: "gpt-5.6-terra" },
          { id: "local-saved", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
        ]),
      },
    });
    await prisma.appConfig.upsert({
      where: { key: "ai.policy" },
      update: { value: JSON.stringify({ mode: "local_only", activeProviderId: "cloud-saved", fallback: [] }) },
      create: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", activeProviderId: "cloud-saved", fallback: [] }) },
    });
    const { GET } = await import("./route");
    const body = await (await GET(ownerRequest("/api/setup/providers"))).json();
    expect(body.data.policy.activeProviderId).toBe("cloud-saved");
    expect(body.data.runtime.effectiveProviderId).toBe("local-saved");
    expect(body.data.runtime.cloudAllowed).toBe(false);
  });

  test("model list uses the stored provider and blocks cloud before authorization", async () => {
    const { POST } = await import("../models/route");
    const local = await POST(ownerRequest("/api/setup/models", {
      method: "POST",
      body: JSON.stringify({ id: "local-saved" }),
    }));
    expect(local.status).toBe(200);
    const localBody = await local.json();
    expect(localBody.data.models).toContain("fake-model");

    const cloud = await POST(ownerRequest("/api/setup/models", {
      method: "POST",
      body: JSON.stringify({ id: "cloud-saved" }),
    }));
    expect(cloud.status).toBe(403);
  });

  test("explicit cloud confirmation persists hybrid mode and the effective cloud model", async () => {
    const { PUT, GET } = await import("./route");
    const providers = [
      { id: "cloud-authorized", name: "Cloud", type: "deepseek", networkScope: "cloud", baseURL: "https://api.deepseek.com/v1", model: "deepseek-flash" },
      { id: "local-authorized", name: "Local", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
    ];
    const put = await PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({
        confirmCloud: true,
        providers,
        policy: { mode: "hybrid", activeProviderId: "cloud-authorized", fallback: [] },
      }),
    }));
    expect(put.status).toBe(200);

    const body = await (await GET(ownerRequest("/api/setup/providers"))).json();
    expect(body.data.policy.mode).toBe("hybrid");
    expect(body.data.runtime.effectiveProviderId).toBe("cloud-authorized");
    expect(body.data.runtime.cloudAllowed).toBe(true);
  });

  test("legacy custom connections without an explicit scope remain editable with their existing key", async () => {
    const { GET, PUT } = await import("./route");
    const { encryptSecret } = await import("@/lib/server/secret-store");
    const legacy = { id: "legacy-scope", type: "openai-compatible", baseURL: "https://example.com/v1", model: "legacy-model" };
    await prisma.appConfig.upsert({
      where: { key: "ai.providers" },
      update: { value: JSON.stringify([legacy]) },
      create: { key: "ai.providers", category: "ai", value: JSON.stringify([legacy]) },
    });
    await prisma.appConfig.upsert({
      where: { key: "secrets.ai.legacy-scope" },
      update: { value: encryptSecret("dummy-legacy-key") },
      create: { key: "secrets.ai.legacy-scope", category: "secrets", value: encryptSecret("dummy-legacy-key") },
    });
    const previous = await (await GET(ownerRequest("/api/setup/providers"))).json();
    expect(previous.data.providers[0].networkScope).toBe("cloud");

    const saved = await PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({ providers: [{ ...previous.data.providers[0], model: "renamed-model" }] }),
    }));
    expect(saved.status).toBe(200);
    const key = await prisma.appConfig.findUnique({ where: { key: "secrets.ai.legacy-scope" } });
    expect(key?.value).toMatch(/^origin-v1:/);
    const { resolveStoredApiKey } = await import("@/lib/server/ai-runtime");
    await expect(resolveStoredApiKey(legacy)).resolves.toBe("dummy-legacy-key");
  });

  test("editing the active cloud origin requires selecting it again", async () => {
    const { PUT, GET } = await import("./route");
    const save = (baseURL: string) => PUT(ownerRequest("/api/setup/providers", {
      method: "PUT",
      body: JSON.stringify({
        confirmCloud: true,
        providers: [{ id: "changed-cloud", type: "openai-compatible", networkScope: "cloud", baseURL, model: "cloud" }],
        policy: { mode: "hybrid", activeProviderId: "changed-cloud", fallback: [] },
      }),
    }));
    expect((await save("https://old.example/v1")).status).toBe(200);
    expect((await save("https://new.example/v1")).status).toBe(200);
    const changed = await (await GET(ownerRequest("/api/setup/providers"))).json();
    expect(changed.data.policy.activeProviderId).toBeNull();
    expect(changed.data.runtime.effectiveProviderId).toBeNull();
    expect((await save("https://new.example/v1")).status).toBe(200);
    const selected = await (await GET(ownerRequest("/api/setup/providers"))).json();
    expect(selected.data.runtime.effectiveProviderId).toBe("changed-cloud");
  });

  test("never returns embedded credentials from a legacy URL", async () => {
    const { GET } = await import("./route");
    await prisma.appConfig.update({
      where: { key: "ai.providers" },
      data: { value: JSON.stringify([{ id: "legacy-embedded", type: "openai-compatible", networkScope: "cloud", baseURL: "https://user:dummy-url-password@example.com/v1", model: "legacy" }]) },
    });
    const result = await GET(ownerRequest("/api/setup/providers"));
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("dummy-url-password");
  });
});
