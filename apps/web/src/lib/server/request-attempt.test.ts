import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";

let prisma: PrismaClient;
let getRequestActionId: typeof import("./request-attempt-service").getRequestActionId;
let getStoredAttempt: typeof import("./request-attempt-service").getStoredAttempt;
let recordRequestAttempt: typeof import("./request-attempt-service").recordRequestAttempt;

beforeAll(async () => {
  const url = createTempDbUrl("t08");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  ({ getRequestActionId, getStoredAttempt, recordRequestAttempt } = await import("./request-attempt-service"));
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("getRequestActionId", () => {
  test("derives the key only from idempotency headers, never from body", () => {
    const withKey = new Request("http://localhost/api/x", {
      headers: { "x-idempotency-key": "user-action-123" },
    });
    expect(getRequestActionId(withKey, "analysis")).toBe("analysis_user-action-123");

    const withRequestId = new Request("http://localhost/api/x", {
      headers: { "x-request-id": "req-abc" },
    });
    expect(getRequestActionId(withRequestId, "analysis")).toBe("analysis_req-abc");

    const noHeaders = new Request("http://localhost/api/x");
    expect(getRequestActionId(noHeaders, "analysis")).toBeUndefined();
  });

  test("sanitizes illegal characters", () => {
    const request = new Request("http://localhost/api/x", {
      headers: { "x-idempotency-key": "a b/c.d" },
    });
    expect(getRequestActionId(request, "analysis")).toBe("analysis_abcd");
  });
});

describe("local request replay", () => {
  test("the same action id returns the saved response without another attempt row", async () => {
    await prisma.user.create({ data: { id: "user_same_key" } });
    const data = { analysisId: "analysis_1", score: 78 };
    await recordRequestAttempt("user_same_key", "analysis", "analysis_retry-1", "success", { data });
    expect(await getStoredAttempt("user_same_key", "analysis_retry-1")).toMatchObject({ status: "success", data });
    expect(await getStoredAttempt("user_same_key", "analysis_retry-1")).toMatchObject({ status: "success", data });
    // 持久事件名保留 quota_action_attempt，升级前未完成的请求仍可重放。
    expect(await prisma.eventLog.count({ where: { userId: "user_same_key", event: "quota_action_attempt" } })).toBe(1);
  });

  test("the same action id is isolated between local owners", async () => {
    await prisma.user.createMany({ data: [{ id: "owner_a" }, { id: "owner_b" }] });
    await recordRequestAttempt("owner_a", "analysis", "analysis_shared", "success", { data: { owner: "a" } });
    expect(await getStoredAttempt("owner_b", "analysis_shared")).toBeNull();
    await recordRequestAttempt("owner_b", "analysis", "analysis_shared", "success", { data: { owner: "b" } });
    expect(await getStoredAttempt("owner_a", "analysis_shared")).toMatchObject({ data: { owner: "a" } });
    expect(await getStoredAttempt("owner_b", "analysis_shared")).toMatchObject({ data: { owner: "b" } });
  });

  test("a successful retry replaces a failed attempt with the same key", async () => {
    await prisma.user.create({ data: { id: "retry_owner" } });
    await recordRequestAttempt("retry_owner", "analysis", "analysis_retry", "failed", { error: "provider_timeout" });
    expect(await getStoredAttempt("retry_owner", "analysis_retry")).toMatchObject({ status: "failed", error: "provider_timeout" });
    await recordRequestAttempt("retry_owner", "analysis", "analysis_retry", "success", { data: { saved: true } });
    const saved = await getStoredAttempt("retry_owner", "analysis_retry");
    expect(saved).toMatchObject({ status: "success", data: { saved: true } });
    expect(saved).not.toHaveProperty("error");
    expect(await prisma.eventLog.count({ where: { userId: "retry_owner", event: "quota_action_attempt" } })).toBe(1);
  });

  test("requests without an action id do not create a replay record", async () => {
    await prisma.user.create({ data: { id: "user_no_key" } });
    await recordRequestAttempt("user_no_key", "analysis", undefined, "success", { data: {} });
    expect(await getStoredAttempt("user_no_key")).toBeNull();
    expect(await prisma.eventLog.count({ where: { userId: "user_no_key" } })).toBe(0);
  });
});