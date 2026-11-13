import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";

let prisma: PrismaClient;
let drills: typeof import("./analysis-drill-service");

beforeAll(async () => {
  const url = createTempDbUrl("analysis-drills");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  drills = await import("./analysis-drill-service");
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

const base = {
  id: "analysis-1-drill-0-1",
  analysisId: "analysis-1",
  drillIndex: 0,
  drillType: "star" as const,
  userAnswer: "我的回答",
  score: 80,
  feedback: "反馈",
  dimensions: { logic: 80, expression: 80, professionalism: 80, structure: 80, depth: 80 },
  createdAt: "2026-11-12T00:00:00.000Z",
};

describe("analysis drill persistence", () => {
  test("saves answers, scores, and completion records per analysis", async () => {
    await drills.saveAnalysisDrill("user-a", base);
    await drills.saveAnalysisDrill("user-a", { ...base, id: "analysis-1-drill-1-1", drillIndex: 1, userAnswer: "第二题" });

    expect(await drills.listAnalysisDrills("user-a", "analysis-1")).toMatchObject([
      { drillIndex: 0, userAnswer: "我的回答", score: 80 },
      { drillIndex: 1, userAnswer: "第二题", score: 80 },
    ]);
    expect(await drills.listAnalysisDrills("user-a", "analysis-2")).toEqual([]);
    expect(await drills.listAnalysisDrills("user-b", "analysis-1")).toEqual([]);
  });

  test("replaces the same drill index on a normal save", async () => {
    await drills.saveAnalysisDrill("user-c", { ...base, analysisId: "analysis-2", score: 60 });
    await drills.saveAnalysisDrill("user-c", { ...base, analysisId: "analysis-2", score: 90, userAnswer: "改进后的回答" });

    const results = await drills.listAnalysisDrills("user-c", "analysis-2");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ score: 90, userAnswer: "改进后的回答" });
  });

  test("legacy fill-missing never replaces an existing completion record", async () => {
    await drills.saveAnalysisDrill("user-d", { ...base, analysisId: "analysis-3", score: 90, userAnswer: "新记录" });
    await drills.saveAnalysisDrill("user-d", {
      ...base,
      analysisId: "analysis-3",
      id: "old-record",
      score: 20,
      userAnswer: "旧记录",
    }, { onlyIfMissing: true });

    const results = await drills.listAnalysisDrills("user-d", "analysis-3");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ score: 90, userAnswer: "新记录" });
  });
});