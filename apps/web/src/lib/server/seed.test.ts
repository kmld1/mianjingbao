import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";

let prisma: PrismaClient;
let runSeed: typeof import("../../../prisma/seed-core").runSeed;
let SYSTEM_USER_ID: string;
let SYSTEM_USER_EMAIL: string;

beforeAll(async () => {
  const url = createTempDbUrl("t13");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  const seedCore = await import("../../../prisma/seed-core");
  runSeed = seedCore.runSeed;
  SYSTEM_USER_ID = seedCore.SYSTEM_USER_ID;
  SYSTEM_USER_EMAIL = seedCore.SYSTEM_USER_EMAIL;
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("consolidated seed", () => {
  test("is idempotent: two runs produce identical counts", async () => {
    await prisma.appConfig.create({
      data: {
        key: "features.flags",
        category: "features",
        value: JSON.stringify({ globalAiEnabled: false, custom: true }),
      },
    });

    await runSeed(prisma);
    await runSeed(prisma);

    const counts = {
      concerns: await prisma.interviewerConcern.count(),
      rolePacks: await prisma.roleExpressionPack.count(),
      aiItems: await prisma.aiUsageTrainingItem.count(),
      questions: await prisma.interviewQuestion.count({ where: { userId: SYSTEM_USER_ID } }),
      companies: await prisma.companyInterviewProfile.count({ where: { userId: SYSTEM_USER_ID } }),
      tasks: await prisma.roleTask.count(),
      appConfigs: await prisma.appConfig.count(),
    };
    expect(counts).toEqual({
      concerns: 14,
      rolePacks: 10,
      aiItems: 8,
      questions: 10,
      companies: 10,
      tasks: 18,
      appConfigs: 1,
    });
  });

  test("uses the system user identity, not the local owner identity", async () => {
    const user = await prisma.user.findUnique({ where: { id: SYSTEM_USER_ID } });
    expect(user?.email).toBe(SYSTEM_USER_EMAIL);
    expect(SYSTEM_USER_EMAIL).toBe("system@mianjingbao.local");
  });

  test("does not overwrite existing user config", async () => {
    const config = await prisma.appConfig.findUnique({ where: { key: "features.flags" } });
    const value = JSON.parse(config?.value ?? "{}");
    expect(value.globalAiEnabled).toBe(false);
    expect(value.custom).toBe(true);
  });
});
