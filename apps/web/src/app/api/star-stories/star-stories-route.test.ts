/**
 * Open Source 0.8 T3.9e：/api/star-stories 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const VALID_STORIES = [
  {
    type: "project",
    situation: "订单系统在高峰期出现缓存穿透，接口延迟飙升。",
    task: "作为后端负责人，需要在两周内解决缓存穿透问题。",
    action: "引入布隆过滤器拦截不存在 key，并补充热点数据预热与降级方案。",
    result: "缓存穿透率下降 90%，接口 P99 延迟从 800ms 降至 120ms。",
    memorizableVersion: "订单重构中我用布隆过滤器解决了缓存穿透，P99 延迟降 85%。",
    naturalVersion: "当时订单接口被恶意刷，缓存全打穿，我上了布隆过滤器，问题直接解决。",
    followUpPoints: ["布隆过滤器的误判率怎么控制？", "降级方案怎么设计？"],
    challengePoints: ["个人贡献边界需讲清", "数据口径要能自证"],
    suggestedDetails: ["补充布隆过滤器容量计算", "补充灰度发布过程"],
    suitableQuestionTypes: ["项目深挖", "技术原理"],
  },
  {
    type: "teamwork",
    situation: "重构涉及三个团队协作，接口协议迟迟未对齐。",
    task: "推动多方在两周内完成协议对齐。",
    action: "组织三次对齐会，输出协议文档并推动联调。",
    result: "协议提前三天定稿，联调一次通过。",
    memorizableVersion: "多团队协议对齐我用了文档化推进，提前三天定稿。",
    naturalVersion: "大家意见不一致，我把分歧点列成清单逐个解决。",
    followUpPoints: ["分歧最大时怎么处理？", "你推动时遇到哪些阻力？"],
    challengePoints: ["跨团队影响力存疑"],
    suggestedDetails: ["补充对齐会纪要样本"],
    suitableQuestionTypes: ["行为面试"],
  },
];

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
    usage: { prompt_tokens: 120, completion_tokens: 90, total_tokens: 210 },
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
  tempDbUrl = createTempDbUrl("star-stories");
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
        res.end(chatBody(JSON.stringify(VALID_STORIES)));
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
  return new Request("http://localhost/api/star-stories", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({
      resumeText: "3 年后端经验，主导订单系统重构，解决缓存穿透问题。",
      jdText: "要求掌握分布式系统设计。",
    }),
  });
}

describe("POST /api/star-stories (migrated to ai-runtime)", () => {
  test("success: STAR 故事数组返回，providerMeta 保持旧字段结构，AiCallLog taskType=star_story", async () => {
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(Array.isArray(body.data.result)).toBe(true);
    expect(body.data.result).toHaveLength(2);
    expect(body.data.result[0].type).toBe("project");
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_star_story" });

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("star_story");

    // 简历进 data block；system 不含用户内容
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<resume>");
    expect(messages[1].content).toContain("订单系统重构");
    expect(messages[0].content).not.toContain("订单系统重构");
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
