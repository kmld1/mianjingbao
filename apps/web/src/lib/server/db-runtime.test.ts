import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createClient } from "@libsql/client";
import type { PrismaClient } from "@/generated/prisma/client";
import { resolveDbConfig } from "./db-config";

const APP_DIR = path.resolve(import.meta.dirname, "../../..");

let tempDir: string;
let prisma: PrismaClient;
let ensureWalMode: typeof import("@/lib/prisma").ensureWalMode;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-dbruntime-"));
});

afterAll(async () => {
  await prisma?.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

function migrateInto(dbPath: string): void {
  execSync("npx prisma migrate deploy", {
    cwd: APP_DIR,
    env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
    stdio: "pipe",
  });
}

describe("wal initialization", () => {
  test("enables wal journal mode on a local sqlite database", async () => {
    const dbPath = path.join(tempDir, "wal-test.db");
    migrateInto(dbPath);
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", `file:${dbPath}`);
    delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
    prisma = (await import("@/lib/prisma")).prisma;
    ensureWalMode = (await import("@/lib/prisma")).ensureWalMode;
    await ensureWalMode(prisma);
    const rows = await prisma.$queryRawUnsafe("PRAGMA journal_mode");
    expect((rows as { journal_mode: string }[])[0].journal_mode).toBe("wal");
  });

  test("wal init is idempotent", async () => {
    await ensureWalMode(prisma);
    await ensureWalMode(prisma);
    const rows = await prisma.$queryRawUnsafe("PRAGMA journal_mode");
    expect((rows as { journal_mode: string }[])[0].journal_mode).toBe("wal");
  });
});

describe("cli migrate and runtime client share one database", () => {
  test.each([["phase-production-build", 0], ["", 1]] as const)("WAL initializes only at runtime (phase=%s)", async (phase, calls) => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", phase);
    delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
    const execute = vi.fn(async () => 0);
    vi.doMock("@/generated/prisma/client", () => ({ PrismaClient: class { $executeRawUnsafe = execute; } }));
    try {
      await import("@/lib/prisma");
      await Promise.resolve();
      expect(execute).toHaveBeenCalledTimes(calls);
    } finally {
      vi.doUnmock("@/generated/prisma/client");
      vi.resetModules();
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("NEXT_PHASE", "");
    }
  });
  test("runtime reads a sentinel written after cli migration", async () => {
    const dbPath = path.join(tempDir, "sentinel.db");
    migrateInto(dbPath);

    const cliSide = createClient({ url: `file:${dbPath}` });
    await cliSide.execute("CREATE TABLE IF NOT EXISTS sentinel (value TEXT)");
    await cliSide.execute("INSERT INTO sentinel (value) VALUES ('same-file-proof')");

    vi.resetModules();
    vi.stubEnv("DATABASE_URL", `file:${dbPath}`);
    delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
    prisma = (await import("@/lib/prisma")).prisma;
    const rows = await prisma.$queryRawUnsafe("SELECT value FROM sentinel");
    expect((rows as { value: string }[])[0].value).toBe("same-file-proof");

    const resolved = resolveDbConfig(process.env);
    expect(resolved.databasePath).toBe(dbPath);
  });
});
