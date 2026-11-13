import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "@/lib/server/test-helpers";

let prisma: PrismaClient;
let route: typeof import("./route");

beforeAll(async () => {
  const url = createTempDbUrl("drafts-route");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
  vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", "drafts-token");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  await prisma.user.create({ data: { id: "draft_owner", name: "本机用户" } });
  await prisma.appConfig.create({
    data: { key: "system.localUser", category: "system", value: JSON.stringify("draft_owner") },
  });
  route = await import("./route");
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

function request(method: string, body?: unknown) {
  return new Request("http://localhost/api/desktop/drafts", {
    method,
    headers: { "content-type": "application/json", "x-mianjingbao-desktop-token": "drafts-token" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("desktop drafts route", () => {
  test("PUT merges and GET returns the saved draft", async () => {
    const put = await route.PUT(request("PUT", { resumeText: "草稿内容", jd: { content: "JD 内容" } }));
    expect(put.status).toBe(200);

    const get = await route.GET(request("GET"));
    const json = await get.json();
    expect(json.success).toBe(true);
    expect(json.data.resumeText).toBe("草稿内容");
    expect(json.data.jd.content).toBe("JD 内容");
  });

  test("rejects invalid field types", async () => {
    const response = await route.PUT(request("PUT", { resumeText: 123 }));
    expect(response.status).toBe(400);
  });

  test("round-trips task answers and per-case interview answers, then removes only the submitted draft", async () => {
    const put = await route.PUT(request("PUT", {
      trainingAnswers: { task_a: "作答草稿" },
      mockInterviews: {
        "case:case_a": { sessionId: "session_a", round: 2, answer: "案例 A 草稿" },
        "case:case_b": { sessionId: "session_b", round: 0, answer: "案例 B 草稿" },
      },
    }));
    expect(put.status).toBe(200);
    expect((await (await route.GET(request("GET"))).json()).data).toMatchObject({
      trainingAnswers: { task_a: "作答草稿" },
      mockInterviews: {
        "case:case_a": { sessionId: "session_a", round: 2, answer: "案例 A 草稿" },
        "case:case_b": { sessionId: "session_b", round: 0, answer: "案例 B 草稿" },
      },
    });
    const clear = await route.PUT(request("PUT", {
      trainingAnswers: { task_a: null },
      mockInterviews: { "case:case_a": { sessionId: "session_a" } },
    }));
    expect(clear.status).toBe(200);
    const saved = (await (await route.GET(request("GET"))).json()).data;
    expect(saved.trainingAnswers).not.toHaveProperty("task_a");
    expect(saved.mockInterviews).toMatchObject({
      "case:case_a": { sessionId: "session_a" },
      "case:case_b": { sessionId: "session_b", round: 0, answer: "案例 B 草稿" },
    });
    expect(saved.mockInterviews["case:case_a"]).not.toHaveProperty("answer");
  });

  test("rejects oversized content with a stable code", async () => {
    const response = await route.PUT(request("PUT", { resumeText: "x".repeat(20001) }));
    const json = await response.json();
    expect(response.status).toBe(400);
    expect(json.errorCode).toBe("validation_error");
    expect(String(json.error)).toContain("上限");
  });
});
