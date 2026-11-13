import type { AgentId, AgentDefinition, AgentRun, OrchestrationLog, AgentTrace, AnalysisResult } from "./types";

export const AGENT_DEFINITIONS: Record<AgentId, AgentDefinition> = {
  jd_breakdown: {
    id: "jd_breakdown",
    name: "JD拆解",
    nameEn: "JD Breakdown",
    description: "把JD拆成结构化字段",
    descriptionEn: "Break down JD into structured fields",
    icon: "📋",
    color: "#6366f1",
    inputFields: ["jd"],
    outputFields: ["positionName", "requiredSkills", "bonusSkills", "interviewFocus", "followUpDirections", "questionCategories"],
    enabled: true,
    order: 1,
  },
  company_style: {
    id: "company_style",
    name: "公司风格",
    nameEn: "Company Style",
    description: "识别并维护公司面试风格",
    descriptionEn: "Identify and maintain company interview style",
    icon: "🏢",
    color: "#8b5cf6",
    inputFields: ["companyName", "jd"],
    outputFields: ["styleType", "pressureLevel", "questionTypes", "scoringWeights"],
    enabled: true,
    order: 2,
  },
  role_gap: {
    id: "role_gap",
    name: "岗位差距",
    nameEn: "Role Gap",
    description: "分析简历与JD的匹配差距",
    descriptionEn: "Analyze resume-JD matching gap",
    icon: "🎯",
    color: "#ef4444",
    inputFields: ["resume", "jd"],
    outputFields: ["matchedItems", "obviousGaps", "highRiskGaps", "top3SkillsToBuild"],
    enabled: true,
    order: 3,
  },
  star_story: {
    id: "star_story",
    name: "STAR故事",
    nameEn: "STAR Story",
    description: "生成STAR结构面试故事",
    descriptionEn: "Generate STAR structured interview stories",
    icon: "⭐",
    color: "#f59e0b",
    inputFields: ["resume", "jd"],
    outputFields: ["stories", "followUpPoints", "challengePoints"],
    enabled: true,
    order: 4,
  },
  question_gen: {
    id: "question_gen",
    name: "题目生成",
    nameEn: "Question Gen",
    description: "根据岗位和风格生成面试题",
    descriptionEn: "Generate interview questions by role and style",
    icon: "❓",
    color: "#0ea5e9",
    inputFields: ["jd", "styleType", "weakPoints"],
    outputFields: ["questions", "scoringCriteria", "followUpDirections"],
    enabled: true,
    order: 5,
  },
  followup: {
    id: "followup",
    name: "追问引擎",
    nameEn: "Follow-up",
    description: "动态生成追问",
    descriptionEn: "Generate dynamic follow-up questions",
    icon: "🔄",
    color: "#f97316",
    inputFields: ["answer", "question", "weakPoints"],
    outputFields: ["followupType", "followupQuestion", "followupReason"],
    enabled: true,
    order: 6,
  },
  pressure: {
    id: "pressure",
    name: "压力面试",
    nameEn: "Pressure Interview",
    description: "模拟压力面试场景",
    descriptionEn: "Simulate pressure interview scenarios",
    icon: "🔥",
    color: "#dc2626",
    inputFields: ["answer", "pressureMode"],
    outputFields: ["pressureQuestion", "pressureTactic", "brokePoint"],
    enabled: true,
    order: 7,
  },
  debrief: {
    id: "debrief",
    name: "复盘分析",
    nameEn: "Debrief",
    description: "输出最终复盘报告",
    descriptionEn: "Generate final debrief report",
    icon: "📊",
    color: "#059669",
    inputFields: ["transcript", "dimensions", "scores"],
    outputFields: ["overallScore", "strengths", "weaknesses", "roast", "nextBestAction"],
    enabled: true,
    order: 8,
  },
  training_plan: {
    id: "training_plan",
    name: "训练计划",
    nameEn: "Training Plan",
    description: "生成个性化训练计划",
    descriptionEn: "Generate personalized training plan",
    icon: "💪",
    color: "#10b981",
    inputFields: ["weakPoints", "gapReport", "personaType"],
    outputFields: ["tasks", "focusAreas", "recommendedQuestions"],
    enabled: true,
    order: 9,
  },
  growth_profile: {
    id: "growth_profile",
    name: "成长档案",
    nameEn: "Growth Profile",
    description: "记录和总结长期变化",
    descriptionEn: "Track and summarize long-term changes",
    icon: "📈",
    color: "#8b5cf6",
    inputFields: ["history", "scores", "personaHistory"],
    outputFields: ["scoreTrend", "recentProgress", "currentWeakness"],
    enabled: true,
    order: 10,
  },
  share_card: {
    id: "share_card",
    name: "分享卡文案",
    nameEn: "Share Card Copy",
    description: "生成可传播的分享卡文案",
    descriptionEn: "Generate shareable card copy",
    icon: "🎴",
    color: "#ec4899",
    inputFields: ["score", "personaType", "roast"],
    outputFields: ["cardCopy", "cardType"],
    enabled: true,
    order: 11,
  },
  persona: {
    id: "persona",
    name: "人格画像",
    nameEn: "Persona",
    description: "持续更新用户面试人格画像",
    descriptionEn: "Continuously update user interview persona",
    icon: "🧠",
    color: "#6366f1",
    inputFields: ["transcript", "scores", "history"],
    outputFields: ["personalityType", "expressionStyle", "logicStyle", "riskPoints"],
    enabled: true,
    order: 12,
  },
  video_feedback: {
    id: "video_feedback",
    name: "视频气场",
    nameEn: "Video Feedback",
    description: "分析视频表情和镜头表现",
    descriptionEn: "Analyze video expression and camera presence",
    icon: "📹",
    color: "#0ea5e9",
    inputFields: ["videoData", "transcript"],
    outputFields: ["confidenceLevel", "nervousness", "gazeStability", "firstImpression"],
    enabled: true,
    order: 13,
  },
  orchestrator: {
    id: "orchestrator",
    name: "总控调度",
    nameEn: "Orchestrator",
    description: "调度所有Agent并合并结果",
    descriptionEn: "Orchestrate all agents and merge results",
    icon: "🎭",
    color: "#6366f1",
    inputFields: ["userInput"],
    outputFields: ["agentOrder", "keyAgent", "mergedResult", "summary"],
    enabled: true,
    order: 0,
  },
};

export const ORCHESTRATION_FLOW: AgentId[] = [
  "jd_breakdown",
  "company_style",
  "role_gap",
  "star_story",
  "question_gen",
  "followup",
  "pressure",
  "debrief",
  "training_plan",
  "growth_profile",
  "share_card",
  "persona",
  "video_feedback",
];

export const AGENT_LIST: AgentDefinition[] = Object.values(AGENT_DEFINITIONS).sort((a, b) => a.order - b.order);

export const AGENT_PROMPTS: Record<AgentId, string> = {
  jd_breakdown: "你是JD拆解专家。把JD拆成：岗位名称、核心职责、必备技能、加分技能、重点考察能力、风险点、适合追问方向、适合出题方向。输出JSON。",
  company_style: "你是公司风格识别专家。根据公司名和JD判断面试风格类型(big_tech/startup/soe/foreign/tech_driven/business_driven/strict_pressure/casual)，给出压力等级、常见题型、评分权重。输出JSON。",
  role_gap: "你是岗位差距分析专家。对比简历和JD，找出匹配项、短板、高风险缺口、最该补的能力、冲刺程度、下一步优先级。输出JSON。",
  star_story: "你是STAR故事生成专家。根据简历和岗位要求，生成6类STAR故事：项目、实习、行为、团队协作、解决问题、临场应变。每个故事包含situation/task/action/result/记忆版/自然版/追问点/挑战点。输出JSON。",
  question_gen: "你是面试题生成专家。根据岗位、公司风格、用户弱项生成题目：项目经历题、专业题、行为题、岗位匹配题、压力题、追问题。输出JSON。",
  followup: "你是追问引擎。根据用户回答动态生成追问：深挖型、反驳型、细节型、证据型、why型、验证型。输出JSON含followupType和followupQuestion。",
  pressure: "你是压力面试模拟专家。在压力模式下模拟：打断、怀疑、反问、挑战、逼近细节、逼近结果、逼近真实性。输出JSON含pressureQuestion和pressureTactic。",
  debrief: "你是复盘分析专家。输出最终复盘：总分、五维评分、锐评、优势、短板、失分点、面试官可能疑虑、下一步建议。输出JSON。",
  training_plan: "你是训练计划生成专家。生成个性化训练计划：今日任务、本周重点、推荐题目、推荐追问、推荐模拟面试、推荐复盘重点。输出JSON。",
  growth_profile: "你是成长档案专家。记录和总结长期变化：分数趋势、人格趋势、高频失分点变化、最近进步、当前短板、适合岗位变化。输出JSON。",
  share_card: "你是分享卡文案专家。把分析结果转成可传播内容：面试官锐评卡文案、成长趋势卡文案、面试人格卡文案、失败复盘卡文案。输出JSON含cardCopy和cardType。",
  persona: "你是人格画像专家。持续更新用户画像：面试人格类型、表达风格、逻辑风格、紧张程度、高风险点、适合岗位。输出JSON。",
  video_feedback: "你是视频气场反馈专家。分析视频表情和镜头表现：自信度、紧张感、眼神稳定度、表情稳定度、镜头观感、面试官第一印象。输出JSON。",
  orchestrator: "你是总控调度专家。根据用户输入决定调用哪些Agent、什么顺序、如何合并结果。输出JSON含agentOrder、keyAgent、mergedResult、summary。",
};

const AGENT_RUNS_KEY = "mianjingbao_agent_runs";
const ORCHESTRATION_LOGS_KEY = "mianjingbao_orchestration_logs";
const AGENT_CONFIG_KEY = "mianjingbao_agent_config";

export function saveAgentRun(run: AgentRun): void {
  if (typeof window === "undefined") return;
  const runs = getAgentRuns();
  runs.unshift(run);
  if (runs.length > 100) runs.length = 100;
  localStorage.setItem(AGENT_RUNS_KEY, JSON.stringify(runs));
}

export function getAgentRuns(agentId?: AgentId): AgentRun[] {
  if (typeof window === "undefined") return [];
  const raw = localStorage.getItem(AGENT_RUNS_KEY);
  if (!raw) return [];
  try {
    const runs: AgentRun[] = JSON.parse(raw);
    if (agentId) return runs.filter((r) => r.agentId === agentId);
    return runs;
  } catch {
    return [];
  }
}

export function getAgentErrors(): Record<AgentId, number> {
  const runs = getAgentRuns();
  const errors: Record<string, number> = {};
  for (const r of runs) {
    if (!r.success) {
      errors[r.agentId] = (errors[r.agentId] || 0) + 1;
    }
  }
  return errors as Record<AgentId, number>;
}

export function getAgentAvgDuration(): Record<AgentId, number> {
  const runs = getAgentRuns();
  const totals: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const r of runs) {
    totals[r.agentId] = (totals[r.agentId] || 0) + r.durationMs;
    counts[r.agentId] = (counts[r.agentId] || 0) + 1;
  }
  const avg: Record<string, number> = {};
  for (const id of Object.keys(totals)) {
    avg[id] = Math.round(totals[id] / counts[id]);
  }
  return avg as Record<AgentId, number>;
}

export function saveOrchestrationLog(log: OrchestrationLog): void {
  if (typeof window === "undefined") return;
  const logs = getOrchestrationLogs();
  logs.unshift(log);
  if (logs.length > 30) logs.length = 30;
  localStorage.setItem(ORCHESTRATION_LOGS_KEY, JSON.stringify(logs));
}

export function getOrchestrationLogs(): OrchestrationLog[] {
  if (typeof window === "undefined") return [];
  const raw = localStorage.getItem(ORCHESTRATION_LOGS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function getAgentEnabledConfig(): Record<AgentId, boolean> {
  if (typeof window === "undefined") {
    const config: Record<string, boolean> = {};
    for (const id of Object.keys(AGENT_DEFINITIONS) as AgentId[]) {
      config[id] = true;
    }
    return config as Record<AgentId, boolean>;
  }
  const raw = localStorage.getItem(AGENT_CONFIG_KEY);
  if (!raw) {
    const config: Record<string, boolean> = {};
    for (const id of Object.keys(AGENT_DEFINITIONS) as AgentId[]) {
      config[id] = true;
    }
    return config as Record<AgentId, boolean>;
  }
  try {
    return JSON.parse(raw);
  } catch {
    const config: Record<string, boolean> = {};
    for (const id of Object.keys(AGENT_DEFINITIONS) as AgentId[]) {
      config[id] = true;
    }
    return config as Record<AgentId, boolean>;
  }
}

export function setAgentEnabledConfig(configOrId: Record<AgentId, boolean> | AgentId, value?: boolean): void {
  if (typeof window === "undefined") return;
  if (typeof configOrId === "string") {
    const current = getAgentEnabledConfig();
    current[configOrId] = value ?? true;
    localStorage.setItem(AGENT_CONFIG_KEY, JSON.stringify(current));
  } else {
    localStorage.setItem(AGENT_CONFIG_KEY, JSON.stringify(configOrId));
  }
}

export function getMostFailedAgent(): AgentId | null {
  const errors = getAgentErrors();
  let maxErrors = 0;
  let worst: AgentId | null = null;
  for (const [id, count] of Object.entries(errors)) {
    if (count > maxErrors) {
      maxErrors = count;
      worst = id as AgentId;
    }
  }
  return worst;
}

export function getAgentStats(): {
  totalRuns: number;
  totalErrors: number;
  avgOrchestrationDuration: number;
  avgDuration: number;
  mostFailedAgent: AgentId | null;
  bestPerformingAgent: AgentId | null;
  agentRunCounts: Record<AgentId, number>;
} {
  const runs = getAgentRuns();
  const logs = getOrchestrationLogs();
  const agentRunCounts: Record<string, number> = {};
  let totalErrors = 0;
  const successCounts: Record<string, number> = {};

  for (const r of runs) {
    agentRunCounts[r.agentId] = (agentRunCounts[r.agentId] || 0) + 1;
    if (!r.success) {
      totalErrors++;
    } else {
      successCounts[r.agentId] = (successCounts[r.agentId] || 0) + 1;
    }
  }

  let bestPerformingAgent: AgentId | null = null;
  let maxSuccess = 0;
  for (const [id, count] of Object.entries(successCounts)) {
    if (count > maxSuccess) {
      maxSuccess = count;
      bestPerformingAgent = id as AgentId;
    }
  }

  const avgOrchestrationDuration =
    logs.length > 0
      ? Math.round(logs.reduce((sum, l) => sum + l.totalDurationMs, 0) / logs.length)
      : 0;

  return {
    totalRuns: runs.length,
    totalErrors,
    avgOrchestrationDuration,
    avgDuration: avgOrchestrationDuration,
    mostFailedAgent: getMostFailedAgent(),
    bestPerformingAgent,
    agentRunCounts: agentRunCounts as Record<AgentId, number>,
  };
}

export function getAttributionIcon(weakPoint: string): string {
  const def = findAttributionAgent(weakPoint);
  return def ? def.icon : "🎯";
}

export function getAttributionLabel(weakPoint: string, tAgents: (key: string) => string): string {
  const agentId = findAttributionAgentId(weakPoint);
  const labelMap: Record<string, string> = {
    role_gap: tAgents("fromRoleGap"),
    question_gen: tAgents("fromWeakPoints"),
    company_style: tAgents("fromCompanyStyle"),
    persona: tAgents("fromPersona"),
  };
  return labelMap[agentId] || tAgents("fromWeakPoints");
}

function findAttributionAgentId(weakPoint: string): string {
  const lower = weakPoint.toLowerCase();
  if (lower.includes("匹配") || lower.includes("差距") || lower.includes("缺口") || lower.includes("gap") || lower.includes("match")) return "role_gap";
  if (lower.includes("风格") || lower.includes("公司") || lower.includes("style") || lower.includes("company")) return "company_style";
  if (lower.includes("人格") || lower.includes("表达风格") || lower.includes("逻辑风格") || lower.includes("persona") || lower.includes("紧张")) return "persona";
  return "question_gen";
}

function findAttributionAgent(weakPoint: string): AgentDefinition | null {
  const id = findAttributionAgentId(weakPoint);
  return AGENT_DEFINITIONS[id as AgentId] || null;
}

export function buildAgentTrace(result: AnalysisResult): AgentTrace[] {
  const traces: AgentTrace[] = [];
  if (result.jdBreakdown) traces.push({ agentId: "jd_breakdown", agentName: "JD拆解", conclusion: result.jdBreakdown.positionName + " - " + result.jdBreakdown.mostValuedAbility, isKeyInsight: false });
  if (result.companyProfile) traces.push({ agentId: "company_style", agentName: "公司风格", conclusion: result.companyProfile.styleType + " - " + result.companyProfile.followUpStyle, isKeyInsight: false });
  if (result.roleGapReport) traces.push({ agentId: "role_gap", agentName: "岗位差距", conclusion: result.roleGapReport.mostLikelyFailPoint, isKeyInsight: true });
  if (result.starStories && result.starStories.length > 0) traces.push({ agentId: "star_story", agentName: "STAR故事", conclusion: result.starStories.length + "个故事已生成", isKeyInsight: false });
  if (result.weakPointReport) traces.push({ agentId: "question_gen", agentName: "题目生成", conclusion: result.weakPointReport.vulnerableQuestionTypes.join("、"), isKeyInsight: false });
  if (result.followupAnalysis) traces.push({ agentId: "followup", agentName: "追问引擎", conclusion: result.followupAnalysis.worstFollowupResponse, isKeyInsight: false });
  if (result.pressurePerformance) traces.push({ agentId: "pressure", agentName: "压力面试", conclusion: result.pressurePerformance.weakestUnderPressure, isKeyInsight: false });
  if (result.interviewerCritique) traces.push({ agentId: "debrief", agentName: "复盘分析", conclusion: result.interviewerCritique.roast, isKeyInsight: true });
  if (result.trainingPlan) traces.push({ agentId: "training_plan", agentName: "训练计划", conclusion: result.trainingPlan.title, isKeyInsight: false });
  if (result.trendForecast) traces.push({ agentId: "growth_profile", agentName: "成长档案", conclusion: result.trendForecast.shortTerm30d, isKeyInsight: false });
  if (result.shareCardCopy) traces.push({ agentId: "share_card", agentName: "分享卡文案", conclusion: result.shareCardCopy.slice(0, 50), isKeyInsight: false });
  if (result.personalityProfile) traces.push({ agentId: "persona", agentName: "人格画像", conclusion: result.personalityProfile.name + " - " + result.personalityProfile.description.slice(0, 50), isKeyInsight: true });
  if (result.cameraFeedback) traces.push({ agentId: "video_feedback", agentName: "视频气场", conclusion: result.cameraFeedback.interviewerPerception, isKeyInsight: false });
  return traces;
}
