/**
 * Open Source 0.8 T3.9c：/api/company-debrief 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const VALID_DEBRIEF = {
  companyStyle: "字节跳动面试以深度追问为主，重视数据驱动与工程实践。",
  companyFocusPoints: ["数据驱动的决策能力", "工程实践的深度", "快速学习的意愿"],
  companyRiskPoints: ["回答缺少量化结果", "技术选型缺少权衡过程"],
  styleMismatchPoints: ["泛泛描述可能让面试官怀疑深度"],
  companySpecificQuestions: ["讲一个你通过数据驱动优化的案例", "如何评估技术方案的收益"],
  companySpecificFollowUps: ["追问数据来源", "追问方案取舍"],
  companySpecificTrainingPlan: ["补一轮数据驱动案例训练", "练习方案权衡表达"],
  companySpecificReformAdvice: ["先给数据结论再展开过程", "主动引用项目指标"],
  nextBestAction: "用 STAR 结构重写项目经历并补充量化指标，再模拟一次字节风格面试。",
  confidenceNote: "按字节风格准备后信心可明显提升，重点补数据支撑。",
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
    usage: { prompt_tokens: 110, completion_tokens: 55, total_tokens: 165 },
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
  tempDbUrl = createTempDbUrl("company-debrief");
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
        res.end(chatBody(JSON.stringify(VALID_DEBRIEF)));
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
  return new Request("http://localhost/api/company-debrief", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({
      companyName: "字节跳动",
      styleType: "tech_driven",
      interviewSummary: "整体表现中规中矩，项目深度是最大短板。",
      score: 72,
      dimensions: { logic: 70, expression: 65, professionalism: 75, structure: 68, depth: 72 },
    }),
  });
}

describe("POST /api/company-debrief (migrated to ai-runtime)", () => {
  test("success: 风格化复盘返回，providerMeta 保持旧字段结构，AiCallLog taskType=company_style", async () => {
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.result.companyStyle).toBe(VALID_DEBRIEF.companyStyle);
    expect(body.data.sourceType).toBe("ai_generated");
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_company_style" });

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("company_style");

    // 公司/面试数据进 data block；system 不含用户数据
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<interview_result>");
    expect(messages[1].content).toContain("字节跳动");
    expect(messages[0].content).not.toContain("字节跳动");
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
