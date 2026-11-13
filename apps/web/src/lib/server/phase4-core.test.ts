import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, buildRequest } from "./test-helpers";

let prisma: PrismaClient;
let tempDbUrl: string;

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("p4");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("AUTH_SECRET", "a".repeat(40));
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

async function seedOwner() {
  const owner = await prisma.user.create({
    data: { id: "owner_p4", email: "local@mianjingbao.local", name: "alice", meta: JSON.stringify({ localOwner: true }) },
  });
  await prisma.appConfig.create({ data: { key: "system.localUser", category: "system", value: JSON.stringify(owner.id) } });
  return owner;
}

describe("phase 4 identity single source", () => {
  test("production without session throws AuthRequiredError (no anonymous path)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { getRequestUserId, AuthRequiredError } = await import("./auth-service");
    await expect(getRequestUserId(buildRequest())).rejects.toBeInstanceOf(AuthRequiredError);
    vi.stubEnv("NODE_ENV", "test");
  });

  test("owner session resolves the real owner user id", async () => {
    await seedOwner();
    const { createSessionToken, getRequestUserId } = await import("./auth-service");
    const token = await createSessionToken("owner_p4");
    const userId = await getRequestUserId(buildRequest({ cookie: `mianjingbao_session=${encodeURIComponent(token)}` }));
    expect(userId).toBe("owner_p4");
  });
});
