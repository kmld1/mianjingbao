/**
 * 训练任务类型映射与弱点分类（从 training-task-service 拆出，纯搬移不改逻辑）。
 * 负责：弱点维度 ↔ 任务类型映射、文本关键词分类、难度/优先级映射、follow_up 维度映射。
 */

const WEAKNESS_TO_TASK_TYPE: Record<string, string> = {
  logic: "technical_explain",
  expression: "motivation_answer",
  professionalism: "pressure_mock",
  structure: "star_rewrite",
  depth: "project_deep_dive",
};

const TECHNICAL_KEYWORDS = /技术|算法|系统|架构|代码|Java|React|TypeScript|Spring|MySQL|Redis|并发|性能|数据结构|原理|虚拟|SSR|工程化|框架|协议|缓存|索引|事务|分布式|微服务|组件化|编译|运行时/;

const TECHNICAL_DRILL_TYPES = new Set(["knowledge", "technical", "algorithm", "system", "code", "deep_dive"]);

const TECHNICAL_LOSS_PATTERNS = /技术深度|技术解释|原理理解|技术细节|技术量化|架构说明|技术原理|技术掌握|技术栈/;

function mapWeaknessToTaskType(weakness: string): string {
  return WEAKNESS_TO_TASK_TYPE[weakness.toLowerCase()] ?? "pressure_mock";
}

function classifyDrillToTaskType(drill: { type: string; title: string; targetWeakness: string; prompt: string }): string {
  if (TECHNICAL_DRILL_TYPES.has(drill.type)) return "technical_explain";
  const text = `${drill.title} ${drill.targetWeakness} ${drill.prompt}`;
  if (TECHNICAL_KEYWORDS.test(text)) return "technical_explain";
  if (/STAR|叙事|故事/.test(text)) return "star_rewrite";
  if (/模拟|面试|追问|压力/.test(text)) return "pressure_mock";
  if (/项目|经历|深挖/.test(text)) return "project_deep_dive";
  return "risk_fix";
}

function classifyLossReasonToTaskType(reason: string): string {
  if (TECHNICAL_LOSS_PATTERNS.test(reason) || TECHNICAL_KEYWORDS.test(reason)) return "technical_explain";
  if (/项目|经历|深挖/.test(reason)) return "project_deep_dive";
  return "risk_fix";
}

function mapWeaknessToDifficulty(score?: number): string {
  if (score == null) return "medium";
  if (score < 40) return "hard";
  if (score <= 50) return "medium";
  return "easy";
}

function mapWeaknessToPriority(score?: number): string {
  if (score == null) return "medium";
  if (score < 40) return "high";
  if (score <= 50) return "medium";
  return "low";
}

function mapWeaknessToTaskTypeForNextRound(weakness: string, reason: string, suggestedTaskType: string): string {
  if (suggestedTaskType && suggestedTaskType !== "mock_interview") return suggestedTaskType;
  if (reason.includes("建议补一次 AI 模拟评分")) return "pressure_mock";
  const lower = weakness.toLowerCase();
  if (lower === "structure") return "star_rewrite";
  if (lower === "depth") return "project_deep_dive";
  if (lower === "expression") return "motivation_answer";
  if (lower === "logic") return "technical_explain";
  if (lower === "professionalism") return "pressure_mock";
  return "technical_explain";
}

/** AI 评分 rubric 维度 → follow_up 任务类型/弱点映射。 */
const RUBRIC_FOLLOW_UP_MAP: Record<string, Record<string, { taskType: string; weakness: string }>> = {
  technical_explain: {
    accuracy: { taskType: "technical_explain", weakness: "知识准确性" },
    structure: { taskType: "star_rewrite", weakness: "表达结构" },
    depth: { taskType: "project_deep_dive", weakness: "技术深度" },
    clarity: { taskType: "star_rewrite", weakness: "表达清晰度" },
  },
  project_deep_dive: {
    projectContext: { taskType: "project_deep_dive", weakness: "项目背景表达" },
    responsibility: { taskType: "star_rewrite", weakness: "个人职责表达" },
    technicalDepth: { taskType: "technical_explain", weakness: "技术深度" },
    problemSolving: { taskType: "project_deep_dive", weakness: "问题解决过程" },
    resultMetrics: { taskType: "star_rewrite", weakness: "结果量化表达" },
  },
  star_rewrite: {
    situation: { taskType: "star_rewrite", weakness: "背景交代" },
    task: { taskType: "star_rewrite", weakness: "目标表达" },
    action: { taskType: "project_deep_dive", weakness: "行动细节" },
    result: { taskType: "star_rewrite", weakness: "结果量化" },
    relevance: { taskType: "star_rewrite", weakness: "岗位匹配表达" },
  },
  motivation_answer: {
    relevance: { taskType: "motivation_answer", weakness: "岗位动机匹配" },
    structure: { taskType: "star_rewrite", weakness: "回答结构" },
    specificity: { taskType: "project_deep_dive", weakness: "经历证据" },
    resilience: { taskType: "pressure_mock", weakness: "追问稳定性" },
  },
  pressure_mock: {
    relevance: { taskType: "risk_fix", weakness: "风险回应" },
    structure: { taskType: "star_rewrite", weakness: "压力下表达结构" },
    specificity: { taskType: "project_deep_dive", weakness: "证据补充" },
    resilience: { taskType: "pressure_mock", weakness: "抗压追问" },
  },
  risk_fix: {
    relevance: { taskType: "risk_fix", weakness: "风险点正面回应" },
    structure: { taskType: "star_rewrite", weakness: "澄清结构" },
    specificity: { taskType: "project_deep_dive", weakness: "补充证据" },
    resilience: { taskType: "pressure_mock", weakness: "风险追问稳定性" },
  },
  next_round_preparation: {
    relevance: { taskType: "risk_fix", weakness: "下一轮重点匹配" },
    structure: { taskType: "star_rewrite", weakness: "准备结构" },
    specificity: { taskType: "project_deep_dive", weakness: "材料证据" },
    resilience: { taskType: "pressure_mock", weakness: "下一轮追问预案" },
  },
};

export {
  WEAKNESS_TO_TASK_TYPE,
  TECHNICAL_KEYWORDS,
  TECHNICAL_DRILL_TYPES,
  TECHNICAL_LOSS_PATTERNS,
  mapWeaknessToTaskType,
  classifyDrillToTaskType,
  classifyLossReasonToTaskType,
  mapWeaknessToDifficulty,
  mapWeaknessToPriority,
  mapWeaknessToTaskTypeForNextRound,
  RUBRIC_FOLLOW_UP_MAP,
};
