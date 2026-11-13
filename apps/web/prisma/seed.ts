import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "../src/generated/prisma/client";
import { resolveDbConfig } from "../src/lib/server/db-config";
import { loadLocalEnv } from "../src/lib/server/env-paths";
import { runSeed } from "./seed-core";

async function main() {
  loadLocalEnv();
  const config = resolveDbConfig();
  const prisma = new PrismaClient({
    adapter: new PrismaLibSql({ url: config.url }),
  });
  try {
    await runSeed(prisma);
    console.log(`Seed 完成（provider=${config.provider}, url=${config.url}）`);
  } catch (err) {
    console.error("Seed 失败:", err instanceof Error ? err.message : String(err));
    await prisma.$disconnect();
    process.exit(1);
  }
  await prisma.$disconnect();
}

main();
