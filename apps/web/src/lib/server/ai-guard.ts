import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-contract";
import { getFeatureFlags } from "./config-service";

export async function ensureAiFeatureEnabled(featureKey?: string, headers?: HeadersInit, featureDisabledMessage?: string) {
  const flags = await getFeatureFlags();
  if (!flags.globalAiEnabled) {
    return NextResponse.json(errorResponse("ai_disabled", "forbidden"), { status: 403, headers });
  }
  if (featureKey && !Boolean((flags as Record<string, unknown>)[featureKey])) {
    return NextResponse.json({
      ...errorResponse("feature_disabled", "forbidden"),
      ...(featureDisabledMessage ? { message: featureDisabledMessage } : {}),
    }, { status: 403, headers });
  }
  return null;
}

export async function assertGlobalAiEnabled(headers?: HeadersInit) {
  return ensureAiFeatureEnabled(undefined, headers);
}

/** 桌面 Community 版不区分付费层级；保留返回结构供既有 prompt 使用。 */
export async function getAiModelAccess(_userId: string) {
  return { isPaidUser: true };
}
