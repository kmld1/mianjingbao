import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "@/generated/prisma/client";
import { resolveDbConfig } from "@/lib/server/db-config";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

const walInitByClient = new WeakMap<PrismaClient, Promise<void>>();

export function ensureWalMode(client: PrismaClient): Promise<void> {
  let init = walInitByClient.get(client);
  if (!init) {
    init = client
      .$executeRawUnsafe("PRAGMA journal_mode=WAL")
      .then(() => undefined)
      .catch((err) => {
        walInitByClient.delete(client);
        throw err instanceof Error ? err : new Error(String(err));
      });
    walInitByClient.set(client, init);
  }
  return init;
}

function createPrismaClient() {
  const config = resolveDbConfig();
  const adapter = new PrismaLibSql({
    url: config.url,
  });
  const client = new PrismaClient({ adapter });

  if (config.provider === "sqlite" && process.env.NODE_ENV !== "test" && process.env.NEXT_PHASE !== "phase-production-build") {
    ensureWalMode(client).catch((err) => {
      console.error(
        `[prisma] WAL 初始化失败：${err instanceof Error ? err.message : String(err)}。数据库仍以非 WAL 模式运行，备份一致性可能受影响。`
      );
    });
  }

  return client;
}

export const prisma = globalForPrisma.prisma || createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
