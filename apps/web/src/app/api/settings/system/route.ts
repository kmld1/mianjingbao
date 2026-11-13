import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserIdOrNull } from "@/lib/server/auth-service";
import { resolveDbConfig } from "@/lib/server/db-config";
import { getSetupState } from "@/lib/server/setup-service";

export const runtime = "nodejs";

function maskPath(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  const fileName = parts[parts.length - 1] ?? "";
  return parts.length > 1 ? `…/${fileName}` : fileName;
}

/** 系统与数据库真实状态（本机用户可见；不含任何 secret / 绝对路径 / 业务数据）。 */
export async function GET(request: Request) {
  try {
    const userId = await getRequestUserIdOrNull(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401 });
    }
    const config = resolveDbConfig(process.env);
    const setup = await getSetupState();
    let migrationsApplied = 0;
    try {
      const rows = await prisma.$queryRaw<Array<{ count: number }>>`SELECT COUNT(*) as count FROM _prisma_migrations`;
      migrationsApplied = Number(rows[0]?.count) || 0;
    } catch {
      // 未迁移：_prisma_migrations 不存在
      migrationsApplied = 0;
    }

    const system = {
      appVersion: "0.1.0",
      nodeVersion: process.version,
      database: {
        provider: config.provider,
        path: config.databasePath ? maskPath(config.databasePath) : config.url,
        status: "connected",
        migrationsApplied,
      },
      setup: {
        completed: setup.completed,
        requiresSetup: setup.requiresSetup,
      },
      health: "ok",
    };
    return NextResponse.json(successResponse(system));
  } catch (err) {
    return NextResponse.json(
      errorResponse(err instanceof Error ? err.message : "system info unavailable", "internal_error"),
      { status: 500 }
    );
  }
}
