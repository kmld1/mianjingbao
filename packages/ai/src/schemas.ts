import { z } from "zod";

export const ScoreDimensionsSchema = z.object({
  logic: z.number().min(0).max(100),
  expression: z.number().min(0).max(100),
  professionalism: z.number().min(0).max(100),
  structure: z.number().min(0).max(100),
  depth: z.number().min(0).max(100),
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
  fitScore: z.number().min(0).max(100),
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

export const PersonalityTypeEnum = z.enum(["logical", "expressive", "anxious", "rote", "deep", "divergent", "packaged", "project"]);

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
  overallScore: z.number().min(0).max(100),
  dimensions: ScoreDimensionsSchema,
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
  trendForecast: TrendForecastSchema,
  topLossReasons: z.array(z.string().min(1)).min(3),
  trainingPlan: TrainingPlanSchema,
  shareCardCopy: z.string().min(1),
});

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
});

const TrainingDimensionScoreSchema = z.number().min(0).max(100).multipleOf(0.01);

// 正式训练评分的必填证据和反馈。
const CoachFeedbackFields = {
  coachProblems: z.string().trim().min(1),
  coachWhy: z.string().trim().min(1),
  coachHowToFix: z.string().trim().min(1),
  coachStructure: z.string().trim().min(1),
  coachNext: z.string().trim().min(1),
};

export const TechnicalExplainScoreSchema = z.object({
  score: TrainingDimensionScoreSchema.optional(),
  feedback: z.string().trim().min(1),
  evidence: z.string().trim().min(1).max(200),
  nextAction: z.string().trim().min(1),
  rubricBreakdown: z.strictObject({
    accuracy: TrainingDimensionScoreSchema,
    structure: TrainingDimensionScoreSchema,
    depth: TrainingDimensionScoreSchema,
    clarity: TrainingDimensionScoreSchema,
  }),
  ...CoachFeedbackFields,
});

export const ProjectDeepDiveScoreSchema = z.object({
  score: TrainingDimensionScoreSchema.optional(),
  feedback: z.string().trim().min(1),
  evidence: z.string().trim().min(1).max(200),
  nextAction: z.string().trim().min(1),
  rubricBreakdown: z.strictObject({
    projectContext: TrainingDimensionScoreSchema,
    responsibility: TrainingDimensionScoreSchema,
    technicalDepth: TrainingDimensionScoreSchema,
    problemSolving: TrainingDimensionScoreSchema,
    resultMetrics: TrainingDimensionScoreSchema,
  }),
  ...CoachFeedbackFields,
});

export const StarRewriteScoreSchema = z.object({
  score: TrainingDimensionScoreSchema.optional(),
  feedback: z.string().trim().min(1),
  evidence: z.string().trim().min(1).max(200),
  nextAction: z.string().trim().min(1),
  rubricBreakdown: z.strictObject({
    situation: TrainingDimensionScoreSchema,
    task: TrainingDimensionScoreSchema,
    action: TrainingDimensionScoreSchema,
    result: TrainingDimensionScoreSchema,
    relevance: TrainingDimensionScoreSchema,
  }),
  ...CoachFeedbackFields,
});

export const GenericTrainingScoreSchema = z.object({
  score: TrainingDimensionScoreSchema.optional(),
  feedback: z.string().trim().min(1),
  evidence: z.string().trim().min(1).max(200),
  nextAction: z.string().trim().min(1),
  rubricBreakdown: z.strictObject({
    relevance: TrainingDimensionScoreSchema,
    structure: TrainingDimensionScoreSchema,
    specificity: TrainingDimensionScoreSchema,
    resilience: TrainingDimensionScoreSchema,
  }),
  ...CoachFeedbackFields,
});

export const MockInterviewTurnSchema = z.object({
  feedback: z.string(),
  score: z.number().min(0).max(100),
  nextQuestion: z.string().min(1),
  isFinished: z.boolean(),
  finalSummary: z.string(),
});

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

export function repairAnalysisResult(raw: Record<string, unknown>): Record<string, unknown> {
  const missingFields: string[] = [];
  const requiredTopFields = [
    "overallScore", "dimensions", "strengths", "weaknesses",
    "suggestions", "perQuestion", "summary", "actionPlan",
    "drillPlan", "mockInterviewTopics", "roleFitSummary", "nextBestAction",
    "personalityType", "personalityProfile", "interviewerCritique",
    "trendForecast", "topLossReasons", "trainingPlan", "shareCardCopy",
  ];

  const fieldDefaults: Record<string, unknown> = {
    overallScore: 50,
    dimensions: { logic: 50, expression: 50, professionalism: 50, structure: 50, depth: 50 },
    strengths: ["Basic communication skills acceptable"],
    weaknesses: ["Analysis incomplete, recommend another review"],
    suggestions: ["Use MianJingBao to conduct another complete analysis"],
    perQuestion: [],
    summary: "AI analysis output incomplete, some fields missing. Recommend re-analyzing for a complete report.",
    actionPlan: { focusAreas: ["General interview skills"], weeklyTasks: [], resources: [] },
    drillPlan: [
      { type: "star", title: "Basic Expression Drill", targetWeakness: "Structured Expression", prompt: "Use the STAR method to describe a project experience", evaluationCriteria: "Whether it includes Situation/Task/Action/Result" },
      { type: "knowledge", title: "Professional Knowledge Review", targetWeakness: "Professional Knowledge Depth", prompt: "Review core knowledge points for the position, prepare 5 common follow-up questions", evaluationCriteria: "Whether you can answer accurately and extend to related areas" },
      { type: "intro", title: "Self-Introduction Optimization", targetWeakness: "Self-Introduction", prompt: "Prepare a 60-second self-introduction highlighting core competitiveness", evaluationCriteria: "Whether you can state 3 core advantages within 60 seconds" },
    ],
    mockInterviewTopics: ["Self-introduction", "Project experience", "Position-specific knowledge"],
    roleFitSummary: { fitScore: 50, bestFitRoles: ["General position"], gapAnalysis: "Analysis incomplete, unable to accurately assess role fit" },
    nextBestAction: "Recommend conducting another complete interview review for more precise analysis",
    personalityType: "logical",
    personalityProfile: {
      type: "logical", name: "逻辑型",
      description: "面试表现以逻辑推理见长，善于结构化分析问题，但可能缺乏情感表达和灵活性",
      strengths: ["逻辑清晰，回答有条理", "善于拆解复杂问题"],
      weaknesses: ["表达偏干涩缺乏感染力", "面对开放性问题灵活性不足"],
      bestFitRoles: ["后端开发", "数据分析师", "架构师"],
      trainingAdvice: ["练习用故事化方式包装技术回答", "增加对开放性问题的发散训练", "模拟面试中刻意加入情感表达"],
      interviewTips: ["回答时适当加入个人感受和思考过程", "遇到开放题先发散再收敛", "用具体案例代替纯逻辑推导"],
      passProbability: 50,
    },
    interviewerCritique: {
      lossPoints: ["回答缺乏具体案例支撑", "表达过于抽象不够生动", "未展示对业务的深入理解"],
      followUpTriggers: ["技术选型原因可能被追问", "项目细节可能被深挖", "团队协作方式可能被追问"],
      suspicions: ["回答过于模板化可能被质疑真实性", "缺乏细节可能被怀疑参与度"],
      improvements: ["用STAR法则补充具体案例", "增加对业务背景的理解和表达", "练习用更生动的方式阐述技术决策"],
      roast: "逻辑不错但像在背稿，面试官更想听到真实判断",
    },
    trendForecast: {
      shortTerm30d: "重点强化表达生动性，每天练习一个技术故事化表达",
      midTerm90d: "系统提升开放性问题应对能力，建立个人回答素材库",
      longTerm365d: "全面发展综合面试能力，从技术深度到沟通表达全面突破",
      riskAlerts: ["长期忽视表达训练可能导致面试通过率停滞", "过度依赖逻辑可能限制职业发展空间"],
    },
    topLossReasons: ["回答缺乏具体案例和细节", "表达方式偏干涩缺乏感染力", "对业务理解深度不足"],
    trainingPlan: {
      title: "面试能力提升计划",
      tasks: [{ day: "Day1", task: "技术故事化表达训练", description: "用STAR法则将一个技术项目转化为生动故事", estimatedMinutes: 30 }],
      preTestScore: 50, targetScore: 75,
    },
    shareCardCopy: "我的面试人格是【逻辑型】，综合评分50分，通过概率50%。来面经宝测测你的面试人格！",
  };

  for (const field of requiredTopFields) {
    if (!(field in raw) || raw[field] === undefined || raw[field] === null) {
      missingFields.push(field);
    }
  }

  if (missingFields.length === requiredTopFields.length) {
    return fieldDefaults as Record<string, unknown>;
  }

  const repaired: Record<string, unknown> = { ...raw };

  for (const field of missingFields) {
    repaired[field] = fieldDefaults[field];
  }

  if (repaired.perQuestion && Array.isArray(repaired.perQuestion)) {
    repaired.perQuestion = (repaired.perQuestion as unknown[]).map((q, i) => {
      const question = q as Record<string, unknown>;
      const pqRequired = ["interviewerIntent", "problemDiagnosis", "betterAnswerDirection", "drillSuggestion", "followUpQuestion", "improvementTip"];
      const repairedQ = { ...question };
      for (const f of pqRequired) {
        if (!repairedQ[f]) {
          repairedQ[f] = `Q${i + 1} analysis incomplete, recommend re-analysis`;
        }
      }
      if (repairedQ.score === undefined || repairedQ.score === null) repairedQ.score = 50;
      return repairedQ;
    });
  }

  if (!repaired.dimensions || typeof repaired.dimensions !== "object") {
    repaired.dimensions = fieldDefaults.dimensions;
  }

  return repaired;
}

export function buildRepairPrompt(validationErrors: string[]): string {
  const errorList = validationErrors.map((e, i) => `${i + 1}. ${e}`).join("\n");
  return `Your previous JSON output has missing or incorrectly formatted fields. Here are the specific issues:

${errorList}

Please fix these errors and output the complete JSON. Strictly follow all field requirements. Output only JSON, nothing else.`;
}
