import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

let prisma: PrismaClient;
let tempDbUrl: string;
let keyDir: string;
let storedServer: http.Server;
let attackerServer: http.Server;
let storedPort: number;
let attackerPort: number;
let storedHits = 0;
let attackerHits = 0;
let attackerAuthorization: string | undefined;
let storedStatus = 200;
let storedContent = "ok";
const DESKTOP_TOKEN = "test-ai-local-desktop-token";

function chatResponse() {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content: storedContent }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

function createServer(onHit: (request: http.IncomingMessage) => void): http.Server {
  return http.createServer((req, res) => {
    onHit(req);
    if (req.method === "POST" && req.url?.includes("/chat/completions")) {
      if (storedStatus !== 200) {
        res.writeHead(storedStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(chatResponse());
      return;
    }
    res.writeHead(404);
    res.end();
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("test-ai");
  keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-test-ai-key-"));
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
  vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", DESKTOP_TOKEN);
  vi.stubEnv("MIANJINGBAO_SECRET_KEY_FILE", path.join(keyDir, "secrets.key"));
  fs.writeFileSync(path.join(keyDir, "secrets.key"), crypto.randomBytes(32));
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  await prisma.user.create({ data: { id: "local_owner", name: "本机用户" } });
  await prisma.appConfig.create({ data: { key: "system.localUser", value: JSON.stringify("local_owner"), category: "system" } });

  storedServer = createServer(() => { storedHits += 1; });
  attackerServer = createServer((request) => {
    attackerHits += 1;
    attackerAuthorization = request.headers.authorization;
  });
  await listenOnLoopback(storedServer);
  await listenOnLoopback(attackerServer);
  storedPort = (storedServer.address() as AddressInfo).port;
  attackerPort = (attackerServer.address() as AddressInfo).port;
});

beforeEach(async () => {
  storedHits = 0;
  attackerHits = 0;
  attackerAuthorization = undefined;
  storedStatus = 200;
  storedContent = "ok";
  await prisma.appConfig.deleteMany({
    where: { key: { in: ["ai.providers", "ai.policy", "secrets.ai.saved-local", "secrets.ai.saved-cloud"] } },
  });
  const { encryptSecret } = await import("@/lib/server/secret-store");
  await prisma.appConfig.createMany({
    data: [
      {
        key: "ai.providers",
        category: "ai",
        value: JSON.stringify([
          { id: "saved-local", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${storedPort}/v1`, model: "saved-model" },
          { id: "saved-cloud", type: "openai-compatible", networkScope: "cloud", baseURL: `https://127.0.0.1:${attackerPort}/v1`, model: "cloud-model" },
        ]),
      },
      { key: "secrets.ai.saved-local", category: "secrets", value: encryptSecret("stored-key") },
      { key: "secrets.ai.saved-cloud", category: "secrets", value: encryptSecret("cloud-key") },
    ],
  });
});

afterEach(async () => {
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
  await new Promise<void>((resolve, reject) => storedServer.close((err) => (err ? reject(err) : resolve())));
  await new Promise<void>((resolve, reject) => attackerServer.close((err) => (err ? reject(err) : resolve())));
});

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/setup/test-ai", {
    method: "POST",
    headers: { "content-type": "application/json", "x-mianjingbao-desktop-token": DESKTOP_TOKEN },
    body: JSON.stringify(body),
  });
}

describe("setup test-ai diagnostics", () => {
  test.each([undefined, "wrong-desktop-token"])("rejects an unauthorized diagnostic without contacting a model (%s)", async (token) => {
    const { POST } = await import("./route");
    const headers = new Headers({ "content-type": "application/json" });
    if (token) headers.set("x-mianjingbao-desktop-token", token);
    const response = await POST(new Request("http://localhost/api/setup/test-ai", {
      method: "POST", headers, body: JSON.stringify({ id: "saved-local" }),
    }));
    expect(response.status).toBe(401);
    expect(storedHits).toBe(0);
    expect(attackerHits).toBe(0);
  });

  test("does not disclose an origin-bound key even when stored provider metadata has changed", async () => {
    const { encryptProviderApiKey } = await import("@/lib/server/ai-runtime");
    await prisma.appConfig.update({
      where: { key: "secrets.ai.saved-local" },
      data: { value: encryptProviderApiKey(`http://127.0.0.1:${storedPort}/v1`, "old-origin-only-key") },
    });
    await prisma.appConfig.update({
      where: { key: "ai.providers" },
      data: { value: JSON.stringify([{ id: "saved-local", type: "ollama", baseURL: `http://127.0.0.1:${attackerPort}/v1`, model: "m" }]) },
    });
    const { POST } = await import("./route");
    const response = await POST(request({ id: "saved-local" }));
    expect(response.status).toBe(200);
    expect(attackerHits).toBe(1);
    expect(attackerAuthorization).toBe("Bearer not-required");
  });

  test("saved provider ignores a renderer-supplied baseURL and never forwards the stored key", async () => {
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", fallback: [] }) },
    });
    const { POST } = await import("./route");
    const response = await POST(request({
      id: "saved-local",
      baseURL: `http://127.0.0.1:${attackerPort}/v1`,
      model: "attacker-model",
    }));
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.success).toBe(true);
    expect(storedHits).toBe(1);
    expect(attackerHits).toBe(0);
  });

  test.each(["local_only", "unrecognized"])("policy %s blocks a cloud provider before any network attempt", async (mode) => {
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode, fallback: [] }) },
    });
    const { POST } = await import("./route");
    const response = await POST(request({ id: "saved-cloud" }));
    const json = await response.json();

    expect(response.status).toBe(403);
    expect(json.errorCode).toBe("forbidden");
    expect(attackerHits).toBe(0);
  });

  test("unsaved local candidate can be tested with an explicit key", async () => {
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", fallback: [] }) },
    });
    const { POST } = await import("./route");
    const response = await POST(request({
      id: "candidate",
      type: "openai-compatible",
      networkScope: "local",
      baseURL: `http://127.0.0.1:${attackerPort}/v1`,
      model: "candidate-model",
      apiKey: "candidate-key",
    }));

    expect(response.status).toBe(200);
    expect(attackerHits).toBe(1);
    expect(storedHits).toBe(0);
  });

  test("a blank response is not a successful connection test", async () => {
    storedContent = "  ";
    const { POST } = await import("./route");
    const response = await POST(request({ id: "saved-local" }));
    expect(response.status).toBe(502);
    expect((await response.json()).errorCode).toBe("AI_OUTPUT_INVALID");
  });

  test.each(["/api/setup/test-ai", "/api/setup/models"])("%s rejects invalid network scope before making a request", async (route) => {
    await prisma.appConfig.create({ data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid" }) } });
    const { POST } = route.endsWith("test-ai") ? await import("./route") : await import("../models/route");
    const response = await POST(request({
      type: "openai-compatible", networkScope: "unrecognized",
      baseURL: `http://127.0.0.1:${attackerPort}/v1`, model: "candidate-model",
    }));
    expect(response.status).toBe(400);
    expect(attackerHits).toBe(0);
  });
});
