import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";

/** 按应用顺序返回 _prisma_migrations 中的 migration 名单（不是只数数量）。 */
export async function listAppliedMigrations(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT migration_name FROM _prisma_migrations ORDER BY finished_at, migration_name"
  );
  return (rows as { migration_name: string }[]).map((row) => row.migration_name);
}

export function migrationListHash(names: string[]): string {
  return crypto.createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 16);
}
