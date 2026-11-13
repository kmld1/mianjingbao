import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { safeParseJSON } from "@/lib/json-parser";
import { corsHeaders } from "../cors";
import { AGENT_DEFINITIONS, AGENT_PROMPTS, ORCHESTRATION_FLOW, saveAgentRun, saveOrchestrationLog } from "@/lib/agents";
import { buildDataUserMessage, AIError, httpStatusFor } from "@mianjingbao/ai";
import { runAI } from "@/lib/server/ai-runtime";
import type { AgentId, AgentRun, OrchestrationLog } from "@/lib/types";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { ensureAiFeatureEnabled } from "@/lib/server/ai-guard";
import { buildOrchestrateContext, validateOrchestrateInput } from "@/lib/server/orchestrate-input";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rateLimitResult = checkRateLimit(ip);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(
      errorResponse("rate_limited", "rate_limited"),
      { status: 429, headers: corsHeaders() }
    );
  }

  try {
    const rawBody = await req.json().catch(() => undefined);
    const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? rawBody as Record<string, unknown>
      : {};

    const aiDisabled = await ensureAiFeatureEnabled("deepAgent", corsHeaders(), "该功能当前未开放。");
    if (aiDisabled) return aiDisabled;

    const inputError = validateOrchestrateInput(rawBody);
    if (inputError) {
      return NextResponse.json({
        success: false,
        error: inputError.error,
        message: inputError.message,
        ...(inputError.limit ? { limit: inputError.limit } : {}),
        errorCode: "validation_error",
      }, { status: 400, headers: corsHeaders() });
    }

    const userId = await getRequestUserId(req);
    const flow = body.hasVideo === true ? ORCHESTRATION_FLOW : ORCHESTRATION_FLOW.filter(id => id !== "video_feedback");

    const agentResults: Record<string, unknown> = {};
    const runRecords: AgentRun[] = [];
    const orchestrationStart = Date.now();

    const contextStr = buildOrchestrateContext(body);

    for (const agentId of flow) {
      const def = AGENT_DEFINITIONS[agentId];
      if (!def || !def.enabled) continue;

      const runStart = Date.now();
      try {
        const prompt = AGENT_PROMPTS[agentId];
        const enrichedContext = contextStr + (Object.keys(agentResults).length > 0 ? `\n【前序Agent输出摘要】${JSON.stringify(agentResults).slice(0, 2000)}` : "");

        // 用户输入与前序 Agent 输出为 untrusted 数据，进 data block；system 只放 Agent 角色指令
        const completion = await runAI<string>({
          taskType: "orchestration",
          userId,
          requestId: crypto.randomUUID(),
          modelTier: "flash",
          messages: [
            { role: "system", content: prompt },
            {
              role: "user",
              content: buildDataUserMessage({
                instruction: "请严格按你的角色要求输出 JSON。",
                data: [{ label: "task_context", content: enrichedContext }],
              }),
            },
          ],
        });

        const raw = completion.data;
        const parsed = safeParseJSON(raw);
        const durationMs = Date.now() - runStart;

        if (parsed) {
          Object.assign(agentResults, parsed);
          runRecords.push({
            id: `${agentId}-${runStart}`,
            agentId,
            ts: runStart,
            durationMs,
            success: true,
            inputSummary: enrichedContext.slice(0, 100),
            outputKeys: Object.keys(parsed),
          });
        } else {
          runRecords.push({
            id: `${agentId}-${runStart}`,
            agentId,
            ts: runStart,
            durationMs,
            success: false,
            inputSummary: enrichedContext.slice(0, 100),
            outputKeys: [],
            error: "parse_failed",
          });
        }
      } catch (_err) {
        const durationMs = Date.now() - runStart;
        runRecords.push({
          id: `${agentId}-${runStart}`,
          agentId,
          ts: runStart,
          durationMs,
          success: false,
          inputSummary: "",
          outputKeys: [],
          error: "agent_error",
        });
      }
    }

    const totalDurationMs = Date.now() - orchestrationStart;
    const agentsRun = runRecords.map(r => r.agentId);
    const agentResultMap = {} as OrchestrationLog["agentResults"];
    for (const r of runRecords) {
      agentResultMap[r.agentId] = {
        success: r.success,
        durationMs: r.durationMs,
        keyInsight: r.success ? r.outputKeys.join(",") : (r.error || "failed"),
      };
    }

    const keyAgentId = runRecords.find(r => r.success && ["debrief", "role_gap", "persona"].includes(r.agentId))?.agentId || "debrief";

    const orchestrationLog: OrchestrationLog = {
      id: `orch-${orchestrationStart}`,
      ts: orchestrationStart,
      totalDurationMs,
      agentsRun,
      agentResults: agentResultMap,
      orchestratorSummary: `由${agentsRun.length}个专业Agent协作完成分析`,
      keyAgentId: keyAgentId as AgentId,
    };

    for (const r of runRecords) {
      saveAgentRun(r);
    }
    saveOrchestrationLog(orchestrationLog);
    if (Object.keys(agentResults).length === 0) {
      return NextResponse.json(errorResponse("all_agents_failed", "model_error"), { status: 502, headers: corsHeaders() });
    }


    return NextResponse.json(successResponse({
      result: agentResults,
      orchestration: orchestrationLog,
      providerMeta: { providerId: "deepseek", model: "orchestration-multi", isFallback: false, routeReason: "orchestration_multi_agent" },
    }), { headers: corsHeaders() });
  } catch (error) {
    console.error("[orchestrate] Error:", error);
    if (error instanceof AIError) {
      // 迁移前语义保持：未配置 → 500 api_key_missing；其余模型错误统一 502 model_error
      if (error.code === "AI_NOT_CONFIGURED") {
        return NextResponse.json(errorResponse("api_key_missing", "model_error"), { status: 500, headers: corsHeaders() });
      }
      return NextResponse.json(errorResponse(error.code, "model_error"), { status: httpStatusFor(error.code), headers: corsHeaders() });
    }
    return NextResponse.json(errorResponse("internal_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
