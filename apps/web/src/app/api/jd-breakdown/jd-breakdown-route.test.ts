/**
 * Open Source 0.8 T3.9c：/api/jd-breakdown 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const VALID_BREAKDOWN = {
  positionName: "后端开发工程师",
  companyDirection: "互联网电商业务",
  requiredSkills: ["Node.js", "Redis", "分布式系统设计", "消息队列"],
  bonusSkills: ["Kubernetes", "监控告警体系"],
  coreResponsibilities: ["后端服务开发", "性能优化", "系统稳定性保障"],
  interviewFocus: ["系统设计能力", "高并发处理", "缓存与消息队列实践"],
  mostValuedAbility: "在复杂业务场景下做出合理技术决策的能力",
  potentialRisks: ["岗位要求偏高并发经验", "需要独立负责核心链路"],
  followUpDirections: ["追问缓存穿透解决方案", "追问消息队列选型"],
  questionCategories: ["系统设计", "技术原理", "项目深挖"],
};

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
type Scenario = "ok" | "invalid-json" | "fail-500";
let scenario: Scenario = "ok";

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 90, completion_tokens: 40, total_tokens: 130 },
  });
}

async function configureProvider(baseURL: string) {
  await prisma.appConfig.upsert({
    where: { key: "ai.providers" },
    create: { key: "ai.providers", category: "ai", value: JSON.stringify([{ id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL, model: "fake-model" }]) },
    update: { value: JSON.stringify([{ id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL, model: "fake-model" }]) },
  });
  await prisma.appConfig.upsert({
    where: { key: "ai.policy" },
    create: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
    update: { value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("jd-breakdown");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;

  server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requestBodies.push(JSON.parse(body || "{}"));
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_BREAKDOWN)));
        return;
      }
      if (scenario === "invalid-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody("这不是一个 JSON"));
        return;
      }
      if (scenario === "fail-500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

beforeEach(async () => {
  scenario = "ok";
  requestBodies = [];
  await prisma.aiCallLog.deleteMany({});
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

async function loadRoute() {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  return import("./route");
}

function postRequest(): Request {
  return new Request("http://localhost/api/jd-breakdown", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({ jdText: "负责后端服务开发，要求掌握 Node.js、Redis 与分布式系统设计，参与过缓存与消息队列的落地实践。" }),
  });
}

describe("POST /api/jd-breakdown (migrated to ai-runtime)", () => {
  test("success: JD 拆解返回，providerMeta 保持旧字段结构，AiCallLog taskType=jd_breakdown", async () => {
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.result.positionName).toBe("后端开发工程师");
    expect(body.data.sourceType).toBe("ai_generated");
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_jd_breakdown" });

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("jd_breakdown");

    // JD 进 data block；system 不含用户数据
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<job_description>");
    expect(messages[1].content).toContain("Node.js");
    expect(messages[0].content).not.toContain("Node.js");
  });

  test("invalid output: 422 parse_failed model_error", async () => {
    scenario = "invalid-json";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("parse_failed");
    expect(body.errorCode).toBe("model_error");
  });

  test("provider 500: 502 AI_PROVIDER_ERROR model_error", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_PROVIDER_ERROR");
    expect(body.errorCode).toBe("model_error");
  });
});
