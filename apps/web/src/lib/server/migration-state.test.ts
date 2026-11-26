import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";

let prisma: PrismaClient;
let listAppliedMigrations: typeof import("./migration-state").listAppliedMigrations;
let migrationListHash: typeof import("./migration-state").migrationListHash;

beforeAll(async () => {
  const url = createTempDbUrl("t12");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  ({ listAppliedMigrations, migrationListHash } = await import("./migration-state"));
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("migration state", () => {
  test("lists the ordered migration names, not just a count", async () => {
    const names = await listAppliedMigrations();
    expect(names.length).toBe(25);
    expect(names[0]).toBe("20260514191933_rc3_final");
    expect(names.slice(-2)).toEqual([
      "20261106090000_add_read_query_indexes",
      "20261115090000_add_ai_usage_accounting",
    ]);
  });

  test("hash is stable for the same list and differs when the set changes", () => {
    const names = ["a", "b", "c"];
    expect(migrationListHash(names)).toBe(migrationListHash(["a", "b", "c"]));
    expect(migrationListHash(names)).not.toBe(migrationListHash(["a", "b"]));
    expect(migrationListHash(names)).toHaveLength(16);
  });
});
