import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";

const APP_DIR = path.resolve(import.meta.dirname, "../../..");

let tempDir: string;
let prisma: PrismaClient;

async function loadService(dbPath: string) {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", `file:${dbPath}`);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  const mod = await import("./setup-service");
  return mod;
}

beforeAll(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-setup-fresh-"));
});

afterAll(async () => {
  await prisma?.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("fresh database setup status (Release Blocker 回归)", () => {
  test("未迁移的空数据库：getSetupState 不 500，返回 requiresSetup 契约", async () => {
    const dbPath = path.join(tempDir, "fresh-empty.db");
    fs.writeFileSync(dbPath, "");
    const { getSetupState } = await loadService(dbPath);

    const state = await getSetupState();
    expect(state).toMatchObject({
      completed: false,
      databaseReady: false,
      requiresSetup: true,
      ownerCreated: false,
      aiConfigured: false,
      privacyModeConfigured: false,
    });
  });

  test("未迁移的空数据库：isSetupComplete 返回 false（不抛 SQLITE_ERROR）", async () => {
    const dbPath = path.join(tempDir, "fresh-empty-2.db");
    fs.writeFileSync(dbPath, "");
    const { isSetupComplete } = await loadService(dbPath);

    await expect(isSetupComplete()).resolves.toBe(false);
  });

  test("迁移后未完成 setup：databaseReady=true，completed=false，requiresSetup=true", async () => {
    const dbPath = path.join(tempDir, "migrated-not-complete.db");
    execSync("npx prisma migrate deploy", {
      cwd: APP_DIR,
      env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
      stdio: "pipe",
    });
    const { getSetupState } = await loadService(dbPath);

    const state = await getSetupState();
    expect(state.databaseReady).toBe(true);
    expect(state.completed).toBe(false);
    expect(state.requiresSetup).toBe(true);
  });

  test("迁移并完成 setup：completed=true，requiresSetup=false", async () => {
    const dbPath = path.join(tempDir, "migrated-complete.db");
    execSync("npx prisma migrate deploy", {
      cwd: APP_DIR,
      env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
      stdio: "pipe",
    });
    const { getSetupState } = await loadService(dbPath);
    const { setAppConfig } = await import("./config-service");

    await setAppConfig("system.setup", { completedAt: new Date().toISOString(), version: 1 }, "system");
    const state = await getSetupState();
    expect(state.databaseReady).toBe(true);
    expect(state.completed).toBe(true);
    expect(state.requiresSetup).toBe(false);
    expect(state.version).toBe(1);
  });
});
