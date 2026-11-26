import { z } from "zod";
import { extractJsonFromContent } from "@mianjingbao/ai";

const ScoreSchema = z.number().min(0).max(100);
const StoredScoreSchema = ScoreSchema.transform(Math.round);

export const ScoreDimensionsSchema = z.object({
  logic: ScoreSchema,
  expression: ScoreSchema,
  professionalism: ScoreSchema,
  structure: ScoreSchema,
  depth: ScoreSchema,
});

export const PerQuestionSchema = z.object({
  question: z.string().min(1),
  answer: z.string(),
  score: z.number().min(0).max(100),
  interviewerIntent: z.string().min(1),
  problemDiagnosis: z.string().min(1),
  betterAnswerDirection: z.string().min(1),
  drillSuggestion: z.string().min(1),
  followUpQuestion: z.string().min(1),
  improvementTip: z.string().min(1),
});

export const PerQuestionSchemaLoose = z.object({
  question: z.string().min(1),
  answer: z.string().default(""),
  score: z.number().min(0).max(100),
  interviewerIntent: z.string().optional().default(""),
  problemDiagnosis: z.string().optional().default(""),
  betterAnswerDirection: z.string().optional().default(""),
  drillSuggestion: z.string().optional().default(""),
  followUpQuestion: z.string().optional().default(""),
  improvementTip: z.string().optional().default(""),
});

export const DrillTaskSchema = z.object({
  type: z.enum(["star", "deep_dive", "knowledge", "pressure", "intro"]),
  title: z.string().min(1),
  targetWeakness: z.string().min(1),
  prompt: z.string().min(1),
  evaluationCriteria: z.string().min(1),
});

export const RoleFitSummarySchema = z.object({
  fitScore: StoredScoreSchema,
  bestFitRoles: z.array(z.string()).min(1),
  gapAnalysis: z.string().min(1),
});

export const ActionPlanSchema = z.object({
  weeklyTasks: z.array(z.object({
    day: z.string().min(1),
    task: z.string().min(1),
    description: z.string().min(1),
    estimatedMinutes: z.number().min(5).max(120),
  })).min(1).max(7),
  focusAreas: z.array(z.string().min(1)).min(1).max(5),
  resources: z.array(z.object({
    title: z.string().min(1),
    type: z.enum(["article", "video", "practice", "book"]),
    url: z.string().optional(),
  })).min(0).max(5),
});

export const PersonalityTypeEnum = z.enum(["allRounder", "potential", "balanced", "logical", "expressive", "professional", "architect", "deepThinker"]);

export const PersonalityProfileSchema = z.object({
  type: PersonalityTypeEnum,
  name: z.string().min(1),
  description: z.string().min(1),
  strengths: z.array(z.string().min(1)).min(2),
  weaknesses: z.array(z.string().min(1)).min(2),
  bestFitRoles: z.array(z.string().min(1)).min(3),
  trainingAdvice: z.array(z.string().min(1)).min(3),
  interviewTips: z.array(z.string().min(1)).min(3),
  passProbability: z.number().min(0).max(100),
});

export const InterviewerCritiqueSchema = z.object({
  lossPoints: z.array(z.string().min(1)).min(3),
  followUpTriggers: z.array(z.string().min(1)).min(3),
  suspicions: z.array(z.string().min(1)).min(2),
  improvements: z.array(z.string().min(1)).min(3),
  roast: z.string().min(1),
});

export const InterviewerConcernAnalysisSchema = z.object({
  biggestConcern: z.string().min(1),
  concernKey: z.enum(["unclear_contribution", "vague_answer", "role_mismatch", "weak_business", "unverifiable_data", "star_no_result", "unclear_career_change", "resignation_risk", "low_pressure", "illogical_communication", "shallow_project", "no_reflection", "no_company_knowledge", "no_ai_capability"]),
  concernSource: z.string().min(1),
  riskyAnswerSnippets: z.array(z.string().min(1)).min(2),
  correctionAdvice: z.string().min(1),
  nextTrainingTask: z.string().min(1),
});

export const RoleExpressionAdviceSchema = z.object({
  roleKey: z.string().min(1),
  expressionTips: z.array(z.string().min(1)).min(3),
  starAdvice: z.string().min(1),
});

export const AiUsageExpressionAdviceSchema = z.object({
  hasAiCapabilitySignal: z.boolean(),
  aiUsageTips: z.array(z.string().min(1)).min(2),
  aiTrainingRecommended: z.boolean(),
});

export const CompanyQuestionPatternSchema = z.object({
  patternType: z.enum(["project_deep_dive", "behavioral_star", "technical_fundamentals", "system_design", "case_analysis", "pressure_test"]),
  sourceCredibility: z.enum(["high", "medium", "low", "unverified"]),
  trainingQuestions: z.array(z.string().min(1)).min(3),
});

export const TrendForecastSchema = z.object({
  shortTerm30d: z.string().min(1),
  midTerm90d: z.string().min(1),
  longTerm365d: z.string().min(1),
  riskAlerts: z.array(z.string().min(1)).min(2),
});

export const TrainingPlanSchema = z.object({
  title: z.string().min(1),
  tasks: z.array(z.object({
    day: z.string().min(1),
    task: z.string().min(1),
    description: z.string().min(1),
    estimatedMinutes: z.number().min(5).max(120),
  })).min(1),
  preTestScore: z.number().min(0).max(100),
  targetScore: z.number().min(0).max(100),
});

export const AnalysisResultSchemaStrict = z.object({
  overallScore: StoredScoreSchema,
  dimensions: ScoreDimensionsSchema.transform((scores) => ({
    logic: Math.round(scores.logic),
    expression: Math.round(scores.expression),
    professionalism: Math.round(scores.professionalism),
    structure: Math.round(scores.structure),
    depth: Math.round(scores.depth),
  })),
  strengths: z.array(z.string().min(1)).min(2),
  weaknesses: z.array(z.string().min(1)).min(2),
  suggestions: z.array(z.string().min(1)).min(2),
  perQuestion: z.array(PerQuestionSchema).min(1),
  summary: z.string().min(1),
  actionPlan: ActionPlanSchema,
  drillPlan: z.array(DrillTaskSchema).min(3),
  mockInterviewTopics: z.array(z.string().min(1)).min(3),
  roleFitSummary: RoleFitSummarySchema,
  nextBestAction: z.string().min(1),
  personalityType: PersonalityTypeEnum,
  personalityProfile: PersonalityProfileSchema,
  interviewerCritique: InterviewerCritiqueSchema,
  interviewerConcernAnalysis: InterviewerConcernAnalysisSchema,
  roleExpressionAdvice: RoleExpressionAdviceSchema,
  aiUsageExpressionAdvice: AiUsageExpressionAdviceSchema,
  trendForecast: TrendForecastSchema,
  topLossReasons: z.array(z.string().min(1)).min(3),
  trainingPlan: TrainingPlanSchema,
  shareCardCopy: z.string().min(1),
  companyQuestionPattern: CompanyQuestionPatternSchema,
});

// Match prompts require the same scores, but omit these general analysis extras.
export const MatchAnalysisResultSchema = AnalysisResultSchemaStrict.extend({
  jdMatchScore: StoredScoreSchema,
  interviewerConcernAnalysis: InterviewerConcernAnalysisSchema.optional(),
  roleExpressionAdvice: RoleExpressionAdviceSchema.optional(),
  aiUsageExpressionAdvice: AiUsageExpressionAdviceSchema.optional(),
  companyQuestionPattern: CompanyQuestionPatternSchema.optional(),
  resumeHighlights: z.array(z.string()).optional(),
  resumeWeaknesses: z.array(z.string()).optional(),
  jdFitPoints: z.array(z.string()).optional(),
  riskPoints: z.array(z.string()).optional(),
  strengtheningAdvice: z.array(z.string()).optional(),
  followUpDirections: z.array(z.string()).optional(),
  interviewPrepTips: z.array(z.string()).optional(),
  perQuestion: z.array(PerQuestionSchema.extend({
    followUpQuestion: z.string().optional(),
    improvementTip: z.string().optional(),
  })).min(1),
});

export type AnalysisResultData = z.infer<typeof AnalysisResultSchemaStrict>;
export type MatchAnalysisResultData = z.infer<typeof MatchAnalysisResultSchema>;

export function parseCompleteAnalysisJson(raw: string): unknown {
  const json = extractJsonFromContent(raw);
  return json === null ? null : JSON.parse(json);
}

export const AnalysisResultSchemaLoose = z.object({
  overallScore: z.number().min(0).max(100),
  dimensions: ScoreDimensionsSchema.optional(),
  strengths: z.array(z.string().min(1)).min(1).default(["Basic communication skills acceptable"]),
  weaknesses: z.array(z.string().min(1)).min(1).default(["Lack of structured expression in interview performance"]),
  suggestions: z.array(z.string().min(1)).min(1).default(["Recommend conducting another complete review"]),
  perQuestion: z.array(PerQuestionSchemaLoose).min(1).default([]),
  summary: z.string().min(1).default("Analysis result incomplete, please retry"),
  actionPlan: ActionPlanSchema.optional(),
  drillPlan: z.array(DrillTaskSchema).min(1).default([
    { type: "star", title: "Basic Expression Drill", targetWeakness: "Structured Expression", prompt: "Use the STAR method to describe a project experience", evaluationCriteria: "Whether it includes all four elements" },
  ]),
  mockInterviewTopics: z.array(z.string().min(1)).min(1).default(["General interview questions"]),
  roleFitSummary: RoleFitSummarySchema.optional(),
  nextBestAction: z.string().min(1).default("Recommend conducting another complete interview review"),
  personalityType: PersonalityTypeEnum.optional().default("logical"),
  personalityProfile: PersonalityProfileSchema.optional().default({
    type: "logical",
    name: "逻辑型",
    description: "面试表现以逻辑推理见长，善于结构化分析问题，但可能缺乏情感表达和灵活性",
    strengths: ["逻辑清晰，回答有条理", "善于拆解复杂问题"],
    weaknesses: ["表达偏干涩缺乏感染力", "面对开放性问题灵活性不足"],
    bestFitRoles: ["后端开发", "数据分析师", "架构师"],
    trainingAdvice: ["练习用故事化方式包装技术回答", "增加对开放性问题的发散训练", "模拟面试中刻意加入情感表达"],
    interviewTips: ["回答时适当加入个人感受和思考过程", "遇到开放题先发散再收敛", "用具体案例代替纯逻辑推导"],
    passProbability: 50,
  }),
  interviewerCritique: InterviewerCritiqueSchema.optional().default({
    lossPoints: ["回答缺乏具体案例支撑", "表达过于抽象不够生动", "未展示对业务的深入理解"],
    followUpTriggers: ["技术选型原因可能被追问", "项目细节可能被深挖", "团队协作方式可能被追问"],
    suspicions: ["回答过于模板化可能被质疑真实性", "缺乏细节可能被怀疑参与度"],
    improvements: ["用STAR法则补充具体案例", "增加对业务背景的理解和表达", "练习用更生动的方式阐述技术决策"],
    roast: "逻辑不错但像在背稿，面试官更想听到真实判断",
  }),
  interviewerConcernAnalysis: InterviewerConcernAnalysisSchema.optional().default({
    biggestConcern: "回答缺乏具体细节和量化成果",
    concernKey: "vague_answer",
    concernSource: "整体回答停留在概念层面",
    riskyAnswerSnippets: ["回答过于抽象", "缺乏数据支撑"],
    correctionAdvice: "用具体案例和数据替代泛泛描述",
    nextTrainingTask: "练习用STAR结构描述项目经历"
  }),
  roleExpressionAdvice: RoleExpressionAdviceSchema.optional().default({
    roleKey: "general",
    expressionTips: ["用具体案例替代抽象描述", "量化你的成果和贡献", "准备2-3个核心故事"],
    starAdvice: "每个项目经历用STAR结构组织，确保Result部分有量化数据"
  }),
  aiUsageExpressionAdvice: AiUsageExpressionAdviceSchema.optional().default({
    hasAiCapabilitySignal: false,
    aiUsageTips: ["准备1-2个AI提升效率的真实案例", "说明你如何验证AI输出的可靠性"],
    aiTrainingRecommended: true
  }),
  trendForecast: TrendForecastSchema.optional().default({
    shortTerm30d: "重点强化表达生动性，每天练习一个技术故事化表达",
    midTerm90d: "系统提升开放性问题应对能力，建立个人回答素材库",
    longTerm365d: "全面发展综合面试能力，从技术深度到沟通表达全面突破",
    riskAlerts: ["长期忽视表达训练可能导致面试通过率停滞", "过度依赖逻辑可能限制职业发展空间"],
  }),
  topLossReasons: z.array(z.string().min(1)).min(1).default(["回答缺乏具体案例和细节", "表达方式偏干涩缺乏感染力", "对业务理解深度不足"]).optional(),
  trainingPlan: TrainingPlanSchema.optional().default({
    title: "面试能力提升计划",
    tasks: [
      { day: "Day1", task: "技术故事化表达训练", description: "用STAR法则将一个技术项目转化为生动故事", estimatedMinutes: 30 },
    ],
    preTestScore: 50,
    targetScore: 75,
  }),
  shareCardCopy: z.string().min(1).default("我的面试人格是【逻辑型】，综合评分50分，通过概率50%。来面经宝测测你的面试人格！").optional(),
  companyQuestionPattern: CompanyQuestionPatternSchema.optional().default({
    patternType: "behavioral_star",
    sourceCredibility: "unverified",
    trainingQuestions: ["描述一个你解决复杂问题的经历", "说明你如何处理项目中的冲突", "举例说明你的学习能力"]
  }),
});

export const MockInterviewTurnSchema = z.object({
  feedback: z.string(),
  score: z.number().min(0).max(100),
  nextQuestion: z.string().min(1),
  isFinished: z.boolean(),
  finalSummary: z.string(),
  followupType: z.enum(["deep_dig", "challenge", "detail", "why", "evidence", "verify", "none"]).optional().default("none"),
  followupReason: z.string().optional().default(""),
  pressureLevel: z.number().min(1).max(10).optional().default(5),
  improvementTip: z.string().optional().default(""),
});

/** AI 职业教练：个人求职策略（Phase 1）。roadmap 为 30 天提升路线。 */
export const CareerStrategySchema = z.object({
  competitiveness: z.number().int().min(0).max(100),
  strengths: z.array(z.string().min(1)).max(8),
  weaknesses: z.array(z.string().min(1)).max(8),
  topRisk: z.string().min(1),
  roadmap: z.array(z.object({
    day: z.number().int().min(1).max(30),
    focus: z.string().min(1),
    action: z.string().min(1),
    expectedGain: z.string().min(1),
  })).max(30),
  interviewStrategy: z.string().min(1),
  roleAdvice: z.string().min(1),
  summary: z.string().min(1),
});

export type CareerStrategyData = z.infer<typeof CareerStrategySchema>;

export type StrictValidationResult = {
  success: true;
  data: Record<string, unknown>;
  errors?: undefined;
} | {
  success: false;
  data?: undefined;
  errors: string[];
};

export function validateAnalysisResultStrict(data: unknown): StrictValidationResult {
  const result = AnalysisResultSchemaStrict.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data as unknown as Record<string, unknown> };
  }
  return { success: false, errors: result.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`) };
}

export function validateAnalysisResultLoose(data: unknown): { success: boolean; data?: Record<string, unknown>; errors?: string[] } {
  const result = AnalysisResultSchemaLoose.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data as unknown as Record<string, unknown> };
  }
  return { success: false, errors: result.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`) };
}

function isEnglishLocale(locale?: string) {
  return locale?.toLowerCase().startsWith("en") ?? false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function clampScore(value: unknown, fallback = 50) {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(100, Math.max(0, Math.round(num)));
}

function cleanText(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function cleanStringArray(value: unknown, fallback: string[], min = 1) {
  const items = Array.isArray(value)
    ? value.map((item) => cleanText(item, "")).filter(Boolean)
    : typeof value === "string" && value.trim()
      ? [value.trim()]
      : [];
  const merged = [...items];
  for (const item of fallback) {
    if (merged.length >= min) break;
    if (!merged.includes(item)) merged.push(item);
  }
  return merged.length > 0 ? merged : fallback.slice(0, min);
}

function firstPresent(source: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function hasMeaningfulAnalysisSignal(raw: Record<string, unknown>) {
  return Boolean(
    typeof raw.summary === "string" && raw.summary.trim().length > 0 ||
    typeof raw.analysisSummary === "string" && raw.analysisSummary.trim().length > 0 ||
    Array.isArray(raw.perQuestion) && raw.perQuestion.length > 0 ||
    Array.isArray(raw.questions) && raw.questions.length > 0 ||
    Array.isArray(raw.strengths) && raw.strengths.length > 0 ||
    Array.isArray(raw.advantages) && raw.advantages.length > 0 ||
    Array.isArray(raw.weaknesses) && raw.weaknesses.length > 0 ||
    Array.isArray(raw.risks) && raw.risks.length > 0 ||
    Array.isArray(raw.suggestions) && raw.suggestions.length > 0 ||
    Array.isArray(raw.nextSteps) && raw.nextSteps.length > 0 ||
    raw.overallScore !== undefined ||
    raw.score !== undefined ||
    raw.dimensions !== undefined
  );
}

export function normalizeAnalysisResult(raw: Record<string, unknown>, locale = "zh-CN"): { success: true; data: Record<string, unknown>; repaired: boolean } | { success: false; errors: string[] } {
  if (!hasMeaningfulAnalysisSignal(raw)) {
    return { success: false, errors: ["analysis_core_fields_missing"] };
  }

  const repaired = repairAnalysisResult(raw, locale);
  const validation = validateAnalysisResultLoose(repaired);
  if (validation.success && validation.data) {
    return { success: true, data: validation.data, repaired: true };
  }

  return { success: false, errors: validation.errors || ["analysis_schema_invalid_after_normalize"] };
}

export function repairAnalysisResult(raw: Record<string, unknown>, locale = "zh-CN"): Record<string, unknown> {
  const missingFields: string[] = [];
  const en = isEnglishLocale(locale);
  const source: Record<string, unknown> = { ...raw };
  source.overallScore = firstPresent(source, ["overallScore", "score", "totalScore", "finalScore"]);
  source.dimensions = firstPresent(source, ["dimensions", "dimensionScores", "scores"]);
  source.strengths = firstPresent(source, ["strengths", "advantages", "highlights", "positiveSignals"]);
  source.weaknesses = firstPresent(source, ["weaknesses", "risks", "riskPoints", "problems", "gaps"]);
  source.suggestions = firstPresent(source, ["suggestions", "nextSteps", "actionItems", "improvements", "recommendations"]);
  source.perQuestion = firstPresent(source, ["perQuestion", "questions", "questionAnalysis", "questionReviews"]);
  source.summary = firstPresent(source, ["summary", "analysisSummary", "overallComment", "overview"]);
  source.nextBestAction = firstPresent(source, ["nextBestAction", "nextAction", "priorityAction"]);
  source.actionPlan = firstPresent(source, ["actionPlan", "plan"]);
  source.drillPlan = firstPresent(source, ["drillPlan", "practicePlan", "trainingTasks"]);
  source.mockInterviewTopics = firstPresent(source, ["mockInterviewTopics", "mockTopics", "interviewTopics"]);
  source.roleFitSummary = firstPresent(source, ["roleFitSummary", "roleFit", "fitSummary"]);
  const requiredTopFields = [
    "overallScore", "dimensions", "strengths", "weaknesses",
    "suggestions", "perQuestion", "summary", "actionPlan",
    "drillPlan", "mockInterviewTopics", "roleFitSummary", "nextBestAction",
    "personalityType", "personalityProfile", "interviewerCritique",
    "interviewerConcernAnalysis", "roleExpressionAdvice", "aiUsageExpressionAdvice",
    "trendForecast", "topLossReasons", "trainingPlan", "shareCardCopy",
    "companyQuestionPattern",
  ];

  const fieldDefaults: Record<string, unknown> = {
    overallScore: 50,
    dimensions: { logic: 50, expression: 50, professionalism: 50, structure: 50, depth: 50 },
    strengths: en ? ["The answer shows basic communication and role understanding."] : ["回答体现了基础沟通能力和岗位理解。"],
    weaknesses: en ? ["The output is incomplete, so some weak spots need another review."] : ["本次输出不完整，部分短板需要重新复盘确认。"],
    suggestions: en ? ["Run one focused mock answer and add concrete evidence, metrics, and personal contribution."] : ["先完成一次针对性口头练习，补充具体证据、数据和个人贡献。"],
    perQuestion: [{
      question: en ? "Overall interview transcript" : "整体面试记录",
      answer: en ? "The candidate provided interview content for review." : "候选人提供了面试内容用于复盘。",
      score: 50,
      interviewerIntent: en ? "Assess role fit, structure, evidence quality, and follow-up risk." : "判断岗位匹配、表达结构、证据质量和追问风险。",
      problemDiagnosis: en ? "The model output missed part of the structured per-question diagnosis." : "模型输出缺少部分逐题诊断结构。",
      betterAnswerDirection: en ? "Use a clear conclusion first, then support it with context, action, result, and reflection." : "先给结论，再按背景、行动、结果和复盘组织回答。",
      drillSuggestion: en ? "Practice one STAR answer and add measurable results." : "练习一段 STAR 回答，并补充可量化结果。",
      followUpQuestion: en ? "What was your specific contribution and how was the result measured?" : "你的具体贡献是什么，结果如何衡量？",
      improvementTip: en ? "Replace abstract claims with concrete examples and numbers." : "用具体案例和数据替代抽象描述。",
    }],
    summary: en ? "The AI output was partially incomplete. This normalized report keeps usable findings and fills non-critical fields so you can continue training." : "AI 输出存在部分缺字段，本报告保留可用结论并补齐非关键字段，便于继续训练。",
    actionPlan: {
      focusAreas: en ? ["Structured expression", "Evidence quality"] : ["结构化表达", "证据质量"],
      weeklyTasks: [{
        day: "Day1",
        task: en ? "Rewrite one core answer" : "重写一个核心回答",
        description: en ? "Use STAR to rewrite one important answer with evidence, metrics, and reflection." : "用 STAR 结构重写一个重要回答，补充证据、数据和复盘。",
        estimatedMinutes: 30,
      }],
      resources: [],
    },
    drillPlan: [
      { type: "star", title: en ? "STAR Answer Drill" : "STAR 回答训练", targetWeakness: en ? "Structured expression" : "结构化表达", prompt: en ? "Describe one project with Situation, Task, Action, and Result." : "用 Situation、Task、Action、Result 描述一个项目经历。", evaluationCriteria: en ? "Includes context, action, measurable result, and reflection." : "包含背景、行动、可量化结果和复盘。" },
      { type: "knowledge", title: en ? "Role Knowledge Review" : "岗位知识复盘", targetWeakness: en ? "Professional depth" : "专业深度", prompt: en ? "Prepare five likely follow-up questions for the target role." : "围绕目标岗位准备 5 个高频追问。", evaluationCriteria: en ? "Answers are accurate and can extend to related areas." : "回答准确，并能延展到相关场景。" },
      { type: "intro", title: en ? "Self-Introduction Polish" : "自我介绍优化", targetWeakness: en ? "Self-introduction" : "自我介绍", prompt: en ? "Prepare a 60-second introduction with three clear strengths." : "准备 60 秒自我介绍，突出 3 个核心优势。", evaluationCriteria: en ? "States role fit and evidence within 60 seconds." : "60 秒内说清岗位匹配和证据。" },
    ],
    mockInterviewTopics: en ? ["Self-introduction", "Project experience", "Role-specific follow-ups"] : ["自我介绍", "项目经历", "岗位追问"],
    roleFitSummary: { fitScore: 50, bestFitRoles: en ? ["General role"] : ["通用岗位"], gapAnalysis: en ? "The role-fit signal is incomplete and should be confirmed with another review." : "岗位匹配信号不完整，建议通过下一轮复盘确认。" },
    nextBestAction: en ? "Rewrite one core answer with concrete evidence, then start a focused mock interview." : "先用具体证据重写一个核心回答，再开始一次针对性模拟面试。",
    personalityType: "logical",
    personalityProfile: en ? {
      type: "logical", name: "Logical",
      description: "The interview performance leans on structured reasoning. It can be improved by adding concrete stories, emotional presence, and business context.",
      strengths: ["Clear reasoning and structured answers", "Good at breaking down complex issues"],
      weaknesses: ["Answers may feel dry without concrete stories", "Open-ended questions may need more flexibility"],
      bestFitRoles: ["Backend Engineer", "Data Analyst", "Architect"],
      trainingAdvice: ["Wrap technical answers in concise stories", "Practice divergent thinking for open-ended questions", "Add personal judgment and reflection in mock interviews"],
      interviewTips: ["Add context and personal reasoning when answering", "Expand first, then converge for open questions", "Use concrete examples instead of pure logic"],
      passProbability: 50,
    } : {
      type: "logical", name: "逻辑型",
      description: "面试表现以逻辑推理见长，善于结构化分析问题，但需要补充具体故事、情绪表达和业务上下文。",
      strengths: ["逻辑清晰，回答有条理", "善于拆解复杂问题"],
      weaknesses: ["表达偏干涩，缺少具体故事", "面对开放问题时灵活性不足"],
      bestFitRoles: ["后端开发", "数据分析师", "架构师"],
      trainingAdvice: ["练习用故事化方式包装技术回答", "增加开放性问题发散训练", "模拟面试中刻意加入个人判断和复盘"],
      interviewTips: ["回答时加入背景和个人思考", "开放题先发散再收敛", "用具体案例代替纯逻辑推导"],
      passProbability: 50,
    },
    interviewerCritique: en ? {
      lossPoints: ["Answers need more concrete examples", "Some points are too abstract", "Business understanding is not fully demonstrated"],
      followUpTriggers: ["Reasons behind technical choices may be challenged", "Project details may be probed", "Collaboration style may be questioned"],
      suspicions: ["Template-like answers may reduce credibility", "Missing details may raise doubts about ownership"],
      improvements: ["Use STAR to add concrete cases", "Add business background and impact", "Explain technical decisions with trade-offs"],
      roast: "The logic is present, but the interviewer needs more real judgment and evidence.",
    } : {
      lossPoints: ["回答缺乏具体案例支撑", "表达过于抽象不够生动", "未展示对业务的深入理解"],
      followUpTriggers: ["技术选型原因可能被追问", "项目细节可能被深挖", "团队协作方式可能被追问"],
      suspicions: ["回答过于模板化可能被质疑真实性", "缺乏细节可能被怀疑参与度"],
      improvements: ["用 STAR 法则补充具体案例", "增加对业务背景的理解和表达", "练习用更生动的方式阐述技术决策"],
      roast: "逻辑不错但像在背稿，面试官更想听到真实判断。",
    },
    interviewerConcernAnalysis: en ? {
      biggestConcern: "The answer lacks specific details and measurable outcomes.",
      concernKey: "vague_answer",
      concernSource: "Several answers stay at a conceptual level.",
      riskyAnswerSnippets: ["The answer is too abstract", "The result lacks supporting data"],
      correctionAdvice: "Replace generic descriptions with concrete examples, measurable results, and clear ownership.",
      nextTrainingTask: "Practice describing one project with STAR and measurable evidence."
    } : {
      biggestConcern: "回答缺乏具体细节和量化成果",
      concernKey: "vague_answer",
      concernSource: "整体回答停留在概念层面",
      riskyAnswerSnippets: ["回答过于抽象", "缺乏数据支撑"],
      correctionAdvice: "用具体案例和数据替代泛泛描述",
      nextTrainingTask: "练习用STAR结构描述项目经历"
    },
    roleExpressionAdvice: en ? {
      roleKey: "general",
      expressionTips: ["Use concrete cases instead of abstract claims", "Quantify outcomes and personal contribution", "Prepare two to three core stories"],
      starAdvice: "Structure each project story with STAR and make the Result section measurable."
    } : {
      roleKey: "general",
      expressionTips: ["用具体案例替代抽象描述", "量化你的成果和贡献", "准备2-3个核心故事"],
      starAdvice: "每个项目经历用STAR结构组织，确保Result部分有量化数据"
    },
    aiUsageExpressionAdvice: en ? {
      hasAiCapabilitySignal: false,
      aiUsageTips: ["Prepare one or two real examples of using AI to improve work efficiency", "Explain how you verify AI output quality"],
      aiTrainingRecommended: true
    } : {
      hasAiCapabilitySignal: false,
      aiUsageTips: ["准备1-2个AI提升效率的真实案例", "说明你如何验证AI输出的可靠性"],
      aiTrainingRecommended: true
    },
    trendForecast: en ? {
      shortTerm30d: "Focus on making answers more concrete. Practice one story-based answer every day.",
      midTerm90d: "Build a reusable answer library for common open-ended and follow-up questions.",
      longTerm365d: "Develop interview ability across technical depth, business context, and communication.",
      riskAlerts: ["Ignoring evidence quality may limit pass rate", "Over-relying on logic may weaken interviewer trust"],
    } : {
      shortTerm30d: "重点强化表达生动性，每天练习一个技术故事化表达",
      midTerm90d: "系统提升开放性问题应对能力，建立个人回答素材库",
      longTerm365d: "全面发展综合面试能力，从技术深度到沟通表达全面突破",
      riskAlerts: ["长期忽视表达训练可能导致面试通过率停滞", "过度依赖逻辑可能限制职业发展空间"],
    },
    topLossReasons: en ? ["Answers lack concrete cases and details", "Expression is too dry", "Business understanding is not deep enough"] : ["回答缺乏具体案例和细节", "表达方式偏干涩缺乏感染力", "对业务理解深度不足"],
    trainingPlan: en ? {
      title: "Interview Improvement Plan",
      tasks: [{ day: "Day1", task: "Story-based answer drill", description: "Turn one project into a concise STAR story with measurable evidence.", estimatedMinutes: 30 }],
      preTestScore: 50, targetScore: 75,
    } : {
      title: "面试能力提升计划",
      tasks: [{ day: "Day1", task: "技术故事化表达训练", description: "用STAR法则将一个技术项目转化为生动故事", estimatedMinutes: 30 }],
      preTestScore: 50, targetScore: 75,
    },
    shareCardCopy: en ? "My interview profile is Logical, with a score of 50 and a 50% estimated pass probability. Try MianJingBao to review your interview." : "我的面试人格是【逻辑型】，综合评分50分，通过概率50%。来面经宝测测你的面试人格！",
    companyQuestionPattern: en ? {
      patternType: "behavioral_star",
      sourceCredibility: "unverified",
      trainingQuestions: ["Describe a time you solved a complex problem", "Explain how you handled project conflict", "Give an example of your learning ability"]
    } : {
      patternType: "behavioral_star",
      sourceCredibility: "unverified",
      trainingQuestions: ["描述一个你解决复杂问题的经历", "说明你如何处理项目中的冲突", "举例说明你的学习能力"]
    },
  };

  for (const field of requiredTopFields) {
    if (!(field in source) || source[field] === undefined || source[field] === null) {
      missingFields.push(field);
    }
  }

  if (missingFields.length === requiredTopFields.length) {
    return fieldDefaults as Record<string, unknown>;
  }

  const repaired: Record<string, unknown> = { ...source };

  for (const field of missingFields) {
    repaired[field] = fieldDefaults[field];
  }

  repaired.overallScore = clampScore(repaired.overallScore);
  repaired.strengths = cleanStringArray(repaired.strengths, fieldDefaults.strengths as string[], 1);
  repaired.weaknesses = cleanStringArray(repaired.weaknesses, fieldDefaults.weaknesses as string[], 1);
  repaired.suggestions = cleanStringArray(repaired.suggestions, fieldDefaults.suggestions as string[], 1);
  repaired.summary = cleanText(repaired.summary, fieldDefaults.summary as string);
  repaired.nextBestAction = cleanText(
    repaired.nextBestAction,
    cleanStringArray(repaired.suggestions, [fieldDefaults.nextBestAction as string], 1)[0]
  );
  repaired.mockInterviewTopics = cleanStringArray(repaired.mockInterviewTopics, fieldDefaults.mockInterviewTopics as string[], 1);
  repaired.topLossReasons = cleanStringArray(repaired.topLossReasons, fieldDefaults.topLossReasons as string[], 1);
  repaired.shareCardCopy = cleanText(repaired.shareCardCopy, fieldDefaults.shareCardCopy as string);

  if (Array.isArray(repaired.perQuestion)) {
    repaired.perQuestion = (repaired.perQuestion as unknown[]).map((q, i) => {
      const question = isRecord(q) ? q : { question: q };
      const pqRequired = ["interviewerIntent", "problemDiagnosis", "betterAnswerDirection", "drillSuggestion", "followUpQuestion", "improvementTip"];
      const repairedQ = { ...question };
      repairedQ.question = cleanText(firstPresent(repairedQ, ["question", "title", "prompt"]), en ? "Overall interview question" : "整体面试问题");
      repairedQ.answer = cleanText(firstPresent(repairedQ, ["answer", "candidateAnswer", "response"]), "");
      repairedQ.score = clampScore(firstPresent(repairedQ, ["score", "rating"]));
      for (const f of pqRequired) {
        if (!repairedQ[f]) {
          repairedQ[f] = en ? `Q${i + 1} analysis is incomplete; please use this as a temporary training hint.` : `第${i + 1}题分析不完整，请先作为临时训练提示。`;
        }
      }
      return repairedQ;
    });
    if ((repaired.perQuestion as unknown[]).length === 0) {
      repaired.perQuestion = fieldDefaults.perQuestion;
    }
  }

  if (!isRecord(repaired.dimensions)) {
    repaired.dimensions = fieldDefaults.dimensions;
  } else {
    const dims = repaired.dimensions;
    repaired.dimensions = {
      logic: clampScore(firstPresent(dims, ["logic", "logical", "reasoning"])),
      expression: clampScore(firstPresent(dims, ["expression", "communication", "clarity"])),
      professionalism: clampScore(firstPresent(dims, ["professionalism", "professional", "expertise"])),
      structure: clampScore(firstPresent(dims, ["structure", "structured", "organization"])),
      depth: clampScore(firstPresent(dims, ["depth", "deepness", "insight"])),
    };
  }

  if (!isRecord(repaired.actionPlan)) {
    repaired.actionPlan = fieldDefaults.actionPlan;
  } else {
    const plan = repaired.actionPlan;
    const defaultPlan = fieldDefaults.actionPlan as Record<string, unknown>;
    const defaultTasks = defaultPlan.weeklyTasks as Record<string, unknown>[];
    const weeklyTasks = Array.isArray(plan.weeklyTasks) ? plan.weeklyTasks : [];
    repaired.actionPlan = {
      weeklyTasks: (weeklyTasks.length > 0 ? weeklyTasks : defaultTasks).slice(0, 7).map((item, index) => {
        const task: Record<string, unknown> = isRecord(item) ? item : { task: item };
        const fallback = defaultTasks[Math.min(index, defaultTasks.length - 1)];
        return {
          day: cleanText(task.day, cleanText(fallback.day, `Day${index + 1}`)),
          task: cleanText(firstPresent(task, ["task", "title", "name"]), cleanText(fallback.task, en ? "Interview drill" : "面试训练")),
          description: cleanText(task.description, cleanText(fallback.description, en ? "Complete one focused interview drill." : "完成一项针对性面试训练。")),
          estimatedMinutes: Math.min(120, Math.max(5, clampScore(task.estimatedMinutes, 30))),
        };
      }),
      focusAreas: cleanStringArray(plan.focusAreas, defaultPlan.focusAreas as string[], 1).slice(0, 5),
      resources: Array.isArray(plan.resources) ? plan.resources.slice(0, 5).map((item) => {
        const resource: Record<string, unknown> = isRecord(item) ? item : { title: item };
        return {
          title: cleanText(resource.title, en ? "Practice resource" : "训练资源"),
          type: ["article", "video", "practice", "book"].includes(String(resource.type)) ? resource.type : "practice",
          url: typeof resource.url === "string" ? resource.url : undefined,
        };
      }) : [],
    };
  }

  if (!Array.isArray(repaired.drillPlan) || repaired.drillPlan.length === 0) {
    repaired.drillPlan = fieldDefaults.drillPlan;
  } else {
    const defaultDrills = fieldDefaults.drillPlan as Record<string, unknown>[];
    repaired.drillPlan = (repaired.drillPlan as unknown[]).slice(0, 5).map((item, index) => {
      const drill = isRecord(item) ? item : { title: item };
      const fallback = defaultDrills[Math.min(index, defaultDrills.length - 1)];
      const rawType = String(drill.type || fallback.type || "star");
      return {
        type: ["star", "deep_dive", "knowledge", "pressure", "intro"].includes(rawType) ? rawType : "star",
        title: cleanText(firstPresent(drill, ["title", "task", "name"]), cleanText(fallback.title, en ? "Interview drill" : "面试训练")),
        targetWeakness: cleanText(drill.targetWeakness, cleanText(fallback.targetWeakness, en ? "Structured expression" : "结构化表达")),
        prompt: cleanText(drill.prompt, cleanText(fallback.prompt, en ? "Practice one interview answer." : "练习一个面试回答。")),
        evaluationCriteria: cleanText(drill.evaluationCriteria, cleanText(fallback.evaluationCriteria, en ? "Answer is clear and evidence-based." : "回答清晰且有证据支撑。")),
      };
    });
  }

  if (!isRecord(repaired.roleFitSummary)) {
    repaired.roleFitSummary = fieldDefaults.roleFitSummary;
  } else {
    const roleFit = repaired.roleFitSummary;
    const fallback = fieldDefaults.roleFitSummary as Record<string, unknown>;
    repaired.roleFitSummary = {
      fitScore: clampScore(firstPresent(roleFit, ["fitScore", "score"])),
      bestFitRoles: cleanStringArray(roleFit.bestFitRoles, fallback.bestFitRoles as string[], 1),
      gapAnalysis: cleanText(roleFit.gapAnalysis, fallback.gapAnalysis as string),
    };
  }

  const personalityTypes = ["allRounder", "potential", "balanced", "logical", "expressive", "professional", "architect", "deepThinker"];
  if (!personalityTypes.includes(String(repaired.personalityType))) repaired.personalityType = fieldDefaults.personalityType;
  if (!PersonalityProfileSchema.safeParse(repaired.personalityProfile).success) repaired.personalityProfile = fieldDefaults.personalityProfile;
  if (!InterviewerCritiqueSchema.safeParse(repaired.interviewerCritique).success) repaired.interviewerCritique = fieldDefaults.interviewerCritique;
  if (!InterviewerConcernAnalysisSchema.safeParse(repaired.interviewerConcernAnalysis).success) repaired.interviewerConcernAnalysis = fieldDefaults.interviewerConcernAnalysis;
  if (!RoleExpressionAdviceSchema.safeParse(repaired.roleExpressionAdvice).success) repaired.roleExpressionAdvice = fieldDefaults.roleExpressionAdvice;
  if (!AiUsageExpressionAdviceSchema.safeParse(repaired.aiUsageExpressionAdvice).success) repaired.aiUsageExpressionAdvice = fieldDefaults.aiUsageExpressionAdvice;
  if (!TrendForecastSchema.safeParse(repaired.trendForecast).success) repaired.trendForecast = fieldDefaults.trendForecast;
  if (!TrainingPlanSchema.safeParse(repaired.trainingPlan).success) repaired.trainingPlan = fieldDefaults.trainingPlan;
  if (!CompanyQuestionPatternSchema.safeParse(repaired.companyQuestionPattern).success) repaired.companyQuestionPattern = fieldDefaults.companyQuestionPattern;

  return repaired;
}

export function buildRepairPrompt(validationErrors: string[]): string {
  const errorList = validationErrors.map((e, i) => `${i + 1}. ${e}`).join("\n");
  return `Your previous JSON output has missing or incorrectly formatted fields. Here are the specific issues:

${errorList}

Please fix these errors and output the complete JSON. Strictly follow all field requirements. Output only JSON, nothing else.`;
}

export const SprintMustPracticeSchema = z.object({
  question: z.string().min(1),
  whyPriority: z.string().min(1),
  interviewerFocus: z.string().min(1),
  commonMistakes: z.string().min(1),
  answerStructure: z.string().min(1),
  followUpQuestions: z.array(z.string()),
  mockInterviewTopic: z.string().min(1),
});

export const SprintProjectRiskSchema = z.object({
  riskPoint: z.string().min(1),
  likelyFollowUp: z.string().min(1),
  easyToFail: z.string().min(1),
  suggestedEvidence: z.string().min(1),
  starStructure: z.string().min(1),
});

export const SprintSelfIntroSchema = z.object({
  zhVersion: z.string(),
  enVersion: z.string().default(""),
  structureNote: z.string(),
  commonIssues: z.array(z.string()),
});

export const SprintReverseQuestionSchema = z.object({
  question: z.string().min(1),
  category: z.string(),
  whyGood: z.string().min(1),
});

export const SprintChecklistItemSchema = z.object({
  item: z.string().min(1),
  category: z.string(),
  done: z.boolean().default(false),
});

export const SprintPressureFollowUpSchema = z.object({
  question: z.string().min(1),
  purpose: z.string().min(1),
  strategy: z.string().min(1),
});

export const SprintTrainingTaskSchema = z.object({
  task: z.string().min(1),
  type: z.string(),
  estimatedMinutes: z.number().default(15),
});

export const SprintPlanSchema = z.object({
  sprintSummary: z.string().min(1),
  mustPracticeQuestions: z.array(SprintMustPracticeSchema).min(1),
  projectRiskPoints: z.array(SprintProjectRiskSchema).min(1),
  selfIntroduction: SprintSelfIntroSchema,
  reverseQuestions: z.array(SprintReverseQuestionSchema).min(1),
  preInterviewChecklist: z.array(SprintChecklistItemSchema).min(1),
  pressureFollowUps: z.array(SprintPressureFollowUpSchema).min(1),
  sprintTrainingTasks: z.array(SprintTrainingTaskSchema).min(1),
  estimatedPrepTime: z.string(),
  nextBestAction: z.string(),
  confidenceNote: z.string(),
});

export const RoleTaskScoreDimensionSchema = z.object({
  score: z.number().min(0).max(100),
  evidence: z.string(),
  deduction: z.string(),
  improvement: z.string(),
});

export const RoleTaskScoresSchema = z.object({
  problemUnderstanding: RoleTaskScoreDimensionSchema,
  structuredThinking: RoleTaskScoreDimensionSchema,
  roleExpertise: RoleTaskScoreDimensionSchema,
  dataAwareness: RoleTaskScoreDimensionSchema,
  riskAwareness: RoleTaskScoreDimensionSchema,
  communication: RoleTaskScoreDimensionSchema,
  aiCollaboration: RoleTaskScoreDimensionSchema,
});

export const EvidenceCardSchema = z.object({
  role: z.string(),
  scenario: z.string(),
  highlights: z.array(z.string()),
  starStory: z.string(),
  missingEvidence: z.array(z.string()),
  resumeLine: z.string(),
  reverseQuestionPrep: z.string(),
  nextTrainingAdvice: z.string(),
});

export const RoleTaskResultSchema = z.object({
  scores: RoleTaskScoresSchema,
  totalScore: z.number().min(0).max(100),
  biggestConcern: z.string(),
  concernSource: z.string(),
  riskySnippets: z.array(z.string()),
  correctionAdvice: z.string(),
  evidenceCard: EvidenceCardSchema,
  improvementPlan: z.array(z.string()),
  nextTrainingTasks: z.array(z.string()),
  confidenceNote: z.string(),
});

export type RoleTaskResultData = z.infer<typeof RoleTaskResultSchema>;

export const OutcomeAnalysisSchema = z.object({
  outcomeSummary: z.string().min(1),
  likelySuccessFactors: z.array(z.string()),
  likelyRejectionReasons: z.array(z.string()),
  interviewerConcerns: z.array(z.string()),
  riskyAnswerSnippets: z.array(z.string()),
  nextRoundPreparation: z.array(z.string()),
  offerDecisionChecklist: z.array(z.string()),
  salaryNegotiationPrep: z.string(),
  nextTrainingPlan: z.array(z.string()),
  growthUpdate: z.record(z.string(), z.unknown()),
  confidenceNote: z.string(),
});

/** SaaS 3.0 Phase 3：AI 面试复盘——两场模拟面试的对比报告。 */
export const InterviewReviewCompareSchema = z.object({
  summary: z.string().min(1),
  improved: z.array(z.string().min(1)).max(6),
  regressed: z.array(z.string().min(1)).max(6),
  kept: z.array(z.string().min(1)).max(4),
  dimensionDiffs: z.object({
    logic: z.number(),
    expression: z.number(),
    professionalism: z.number(),
    structure: z.number(),
    depth: z.number(),
  }),
  roundComparisons: z.array(z.object({
    roundIndex: z.number().int().min(1),
    question: z.string().min(1),
    oldScore: z.number().int().min(0).max(100),
    newScore: z.number().int().min(0).max(100),
    insight: z.string().min(1),
  })).max(12),
  advice: z.array(z.string().min(1)).max(6),
});
export type InterviewReviewCompareData = z.infer<typeof InterviewReviewCompareSchema>;

/** SaaS 3.0 Phase 4：AI 生成今日作战计划。 */
export const MissionPlanSchema = z.object({
  title: z.string().min(1).max(30),
  summary: z.string().min(1).max(120),
  steps: z.array(z.object({
    sort: z.number().int().min(1),
    title: z.string().min(1).max(40),
    description: z.string().min(1).max(120),
    kind: z.enum(["training", "review", "mock", "prep"]),
    taskId: z.string(),
  })).min(1).max(6),
});
export type MissionPlanData = z.infer<typeof MissionPlanSchema>;
