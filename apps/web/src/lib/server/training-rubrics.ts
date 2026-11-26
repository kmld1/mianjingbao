/**
 * 训练评分标准单一来源。
 *
 * 评分入口（ai-score）与训练任务展示（training-tasks）共用同一份定义；
 * 评分标准、权重或含义变化时提升 TRAINING_RUBRIC_VERSION，历史证据保持原版本。
 */
// v1 relied on model totals. v2 calculates the formal score in application code.
export const TRAINING_RUBRIC_VERSION = "v2";

const GENERIC_SCORE_WEIGHTS = { relevance: 30, structure: 25, specificity: 25, resilience: 20 };
const SCORE_WEIGHTS_BY_TASK_TYPE: Record<string, Record<string, number>> = {
  technical_explain: { accuracy: 30, structure: 20, depth: 30, clarity: 20 },
  project_deep_dive: { projectContext: 15, responsibility: 20, technicalDepth: 30, problemSolving: 20, resultMetrics: 15 },
  star_rewrite: { situation: 15, task: 15, action: 30, result: 25, relevance: 15 },
};

export function getTrainingScoreWeights(taskType: string): Readonly<Record<string, number>> {
  return SCORE_WEIGHTS_BY_TASK_TYPE[taskType] ?? GENERIC_SCORE_WEIGHTS;
}

/** 各维度最多两位小数。按百分比求和后只舍入一次，半分向上，正式成绩为整数。 */
export function calculateTrainingScore(weights: Readonly<Record<string, number>>, breakdown: Record<string, number>): number {
  const weightedHundredths = Object.entries(weights).reduce(
    (sum, [dimension, weight]) => sum + Math.round(breakdown[dimension] * 100) * weight,
    0,
  );
  return Math.round(weightedHundredths / 10_000);
}

export interface TrainingRubric {
  key: string;
  version: string;
  criteria: string[];
}

/** 首个版本化技能：讲清个人贡献和结果。 */
export const PERSONAL_CONTRIBUTION_SKILL = "personal_contribution";
export const PERSONAL_CONTRIBUTION_RUBRIC: TrainingRubric = {
  key: PERSONAL_CONTRIBUTION_SKILL,
  version: TRAINING_RUBRIC_VERSION,
  criteria: [
    "说清个人负责的部分（职责边界）",
    "说明关键行动或取舍（为什么这样做）",
    "用可验证的依据说明结果（数据、反馈或可复现事实）",
  ],
};

export const SKILL_PRACTICE_QUESTIONS = {
  [PERSONAL_CONTRIBUTION_SKILL]: {
    original: "请讲一个你主导或深度参与的项目：你个人负责什么，做过哪些关键取舍，结果如何被验证？",
    transfer: "请换一个项目，说明你个人负责的部分、遇到的关键取舍，以及你如何确认结果真实有效？",
  },
} as const;

const VERSIONED_RUBRICS: Record<string, TrainingRubric> = {
  [PERSONAL_CONTRIBUTION_SKILL]: PERSONAL_CONTRIBUTION_RUBRIC,
};

export function getVersionedRubric(rubricKey: string | null | undefined): TrainingRubric | null {
  if (!rubricKey) return null;
  return VERSIONED_RUBRICS[rubricKey] ?? null;
}

const DEFAULT_RUBRIC_CRITERIA = ["完成训练目标", "输出可验证内容", "记录下一步动作"];

const RUBRIC_CRITERIA_BY_TASK_TYPE: Record<string, string[]> = {
  technical_explain: ["概念准确", "结构清晰", "能举例", "能说明取舍"],
  project_deep_dive: ["项目背景讲清楚", "个人职责明确", "技术深度足够", "问题定位和解决过程具体", "结果可量化"],
  star_rewrite: ["情境具体", "任务目标明确", "行动步骤具体可验证", "结果有量化指标", "贴合岗位要求"],
  motivation_answer: ["动机真实", "匹配岗位", "结合经历", "避免套话"],
  pressure_mock: ["回答稳定", "能承认边界", "能补充证据", "不被追问带偏"],
  risk_fix: ["风险点正面回应", "补充证据", "避免空泛解释", "给出改进动作"],
  next_round_preparation: ["下一轮重点明确", "材料准备完整", "追问预案清楚", "反问问题具体"],
};

export function getTrainingRubric(taskType: string, rubricKey?: string | null): TrainingRubric {
  const versioned = getVersionedRubric(rubricKey);
  if (versioned) return versioned;
  return {
    key: taskType,
    version: TRAINING_RUBRIC_VERSION,
    criteria: RUBRIC_CRITERIA_BY_TASK_TYPE[taskType] ?? DEFAULT_RUBRIC_CRITERIA,
  };
}

export function getTrainingRubricText(taskType: string): string {
  return getTrainingRubric(taskType).criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n");
}