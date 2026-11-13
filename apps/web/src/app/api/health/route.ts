import { NextResponse } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { validateProductionEnv } from "@/lib/env-check";

export async function GET() {
  try {
    const envCheck = validateProductionEnv();
    if (!envCheck.valid) {
      return NextResponse.json(
        errorResponse(`env missing: ${envCheck.missing.join(", ")}`, "internal_error"),
        { status: 503 }
      );
    }

    let dbOk = false;
    try {
      const { prisma } = await import("@/lib/prisma");
      await prisma.$queryRaw`SELECT 1`;
      dbOk = true;
    } catch (e) {
      console.error("[health] database check failed:", e);
    }

    if (!dbOk) {
      return NextResponse.json(
        errorResponse("database_disconnected", "internal_error"),
        { status: 503 }
      );
    }

    return NextResponse.json(
      successResponse({
        status: "ok",
        env: "configured",
        database: "connected",
        version: process.env.npm_package_version || "1.0.0",
        timestamp: new Date().toISOString(),
      })
    );
  } catch (e) {
    console.error("[health] check failed:", e);
    return NextResponse.json(
      errorResponse("health_check_failed", "internal_error"),
      { status: 503 }
    );
  }
}
