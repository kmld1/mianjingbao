import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { buildRequest, createTempDbUrl } from "./test-helpers";

const VALID_SECRET = "c".repeat(64);

let prisma: PrismaClient;
let getRequestUserId: typeof import("./auth-service").getRequestUserId;
let getRequestUserIdOrNull: typeof import("./auth-service").getRequestUserIdOrNull;
let signToken: typeof import("./auth-sign").signToken;
let createSessionToken: typeof import("./auth-service").createSessionToken;

beforeAll(async () => {
  const url = createTempDbUrl("t03");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("AUTH_SECRET", VALID_SECRET);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  ({ getRequestUserId, getRequestUserIdOrNull, createSessionToken } = await import("./auth-service"));
  ({ signToken } = await import("./auth-sign"));
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("getRequestUserId credential trust", () => {
  test("ignores legacy_anon cookie without signature", async () => {
    const request = buildRequest({ cookie: "mianjingbao_legacy_anon=oldVictimId" });
    const userId = await getRequestUserId(request);
    expect(userId).not.toBe("anon_oldVictimId");
    expect(userId.startsWith("anon_")).toBe(true);
  });

  test("ignores x-mjb-anon-id header", async () => {
    const request = buildRequest({ headers: { "x-mjb-anon-id": "anon_hacker" } });
    const userId = await getRequestUserId(request);
    expect(userId).not.toBe("anon_hacker");
    expect(userId.startsWith("anon_")).toBe(true);
  });

  test("accepts signed anon cookie", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const token = await signToken("anon", `anon_known.${future}`);
    const userId = await getRequestUserId(buildRequest({ cookie: `mianjingbao_anon=${encodeURIComponent(token)}` }));
    expect(userId).toBe("anon_known");
  });

  test("accepts signed session cookie", async () => {
    const token = await createSessionToken("user_known");
    const userId = await getRequestUserId(buildRequest({ cookie: `mianjingbao_session=${encodeURIComponent(token)}` }));
    expect(userId).toBe("user_known");
  });

  test("creates the user record for the resolved identity", async () => {
    const request = buildRequest({ cookie: "mianjingbao_legacy_anon=whatever" });
    const userId = await getRequestUserId(request);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    expect(user).not.toBeNull();
    expect(user?.id).toBe(userId);
  });
});

describe("getRequestUserId desktop mode", () => {
  const desktopToken = "desktop-process-token";

  beforeAll(async () => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", desktopToken);
  });

  test("returns the persisted local owner for trusted desktop requests", async () => {
    await prisma.user.upsert({
      where: { id: "desktop_owner" },
      update: {},
      create: { id: "desktop_owner", name: "本机用户", meta: JSON.stringify({ localOwner: true }) },
    });
    await prisma.appConfig.upsert({
      where: { key: "system.localUser" },
      update: { value: JSON.stringify("desktop_owner") },
      create: { key: "system.localUser", category: "system", value: JSON.stringify("desktop_owner") },
    });

    const request = buildRequest({ headers: { "x-mianjingbao-desktop-token": desktopToken, "x-user-id": "attacker" } });
    await expect(getRequestUserId(request)).resolves.toBe("desktop_owner");
  });

  test("rejects desktop requests without the process token", async () => {
    const request = buildRequest({ headers: { "x-user-id": "desktop_owner" } });
    await expect(getRequestUserId(request)).rejects.toMatchObject({ name: "AuthRequiredError" });
  });

  test("does not create a user when the owner pointer is missing", async () => {
    await prisma.appConfig.deleteMany({ where: { key: "system.localUser" } });
    const before = await prisma.user.count();
    const request = buildRequest({ headers: { "x-mianjingbao-desktop-token": desktopToken } });
    await expect(getRequestUserId(request)).rejects.toMatchObject({ name: "AuthRequiredError" });
    expect(await prisma.user.count()).toBe(before);
  });

  test("getRequestUserIdOrNull returns null instead of throwing", async () => {
    const request = buildRequest({ headers: { "x-mianjingbao-desktop-token": "wrong" } });
    await expect(getRequestUserIdOrNull(request)).resolves.toBeNull();
  });
});
