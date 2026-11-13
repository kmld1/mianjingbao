export type PersonalityType = "logical" | "expressive" | "anxious" | "rote" | "deep" | "divergent" | "packaged" | "project";

export interface PersonalityProfile {
  type: PersonalityType;
  name: string;
  description: string;
  strengths: string[];
  weaknesses: string[];
  bestFitRoles: string[];
  trainingAdvice: string[];
  interviewTips: string[];
  passProbability: number;
}

export interface InterviewerCritique {
  lossPoints: string[];
  followUpTriggers: string[];
  suspicions: string[];
  improvements: string[];
  roast: string;
}

export interface TrendForecast {
  shortTerm30d: string;
  midTerm90d: string;
  longTerm365d: string;
  riskAlerts: string[];
}

export interface TrainingPlan {
  title: string;
  tasks: {
    day: string;
    task: string;
    description: string;
    estimatedMinutes: number;
  }[];
  preTestScore: number;
  targetScore: number;
}

export interface AnalysisResult {
  overallScore: number;
  dimensions: ScoreDimensions;
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  perQuestion: PerQuestion[];
  summary: string;
  jobType?: string;
  actionPlan?: ActionPlan;
  drillPlan?: DrillTask[];
  mockInterviewTopics?: string[];
  roleFitSummary?: RoleFitSummary;
  nextBestAction?: string;
  personalityType?: PersonalityType;
  personalityProfile?: PersonalityProfile;
  interviewerCritique?: InterviewerCritique;
  trendForecast?: TrendForecast;
  topLossReasons?: string[];
  trainingPlan?: TrainingPlan;
  shareCardCopy?: string;
}

export interface PerQuestion {
  question: string;
  answer: string;
  score: number;
  interviewerIntent: string;
  problemDiagnosis: string;
  betterAnswerDirection: string;
  drillSuggestion: string;
  followUpQuestion: string;
  improvementTip: string;
}

export interface ScoreDimensions {
  logic: number;
  expression: number;
  professionalism: number;
  structure: number;
  depth: number;
}

export type DrillType = "star" | "deep_dive" | "knowledge" | "pressure" | "intro";

export interface DrillTask {
  type: DrillType;
  title: string;
  targetWeakness: string;
  prompt: string;
  evaluationCriteria: string;
  completed?: boolean;
  completedAt?: string;
  score?: number;
}

export interface RoleFitSummary {
  fitScore: number;
  bestFitRoles: string[];
  gapAnalysis: string;
}

export interface DrillResult {
  id: string;
  drillType: DrillType;
  analysisId: string;
  createdAt: string;
  userAnswer: string;
  score: number;
  feedback: string;
  dimensions?: ScoreDimensions;
}

export type JobType =
  | "tech"
  | "product"
  | "operation"
  | "design"
  | "marketing"
  | "hr"
  | "finance"
  | "general";

export interface JobOption {
  value: JobType;
}

export const JOB_OPTIONS: JobOption[] = [
  { value: "tech" },
  { value: "product" },
  { value: "operation" },
  { value: "design" },
  { value: "marketing" },
  { value: "hr" },
  { value: "finance" },
  { value: "general" },
];

export const INTERVIEW_TYPES = [
  { value: "first_round" },
  { value: "technical" },
  { value: "behavioral" },
  { value: "case" },
  { value: "final" },
] as const;

export interface MockInterviewMessage {
  role: "ai" | "user";
  content: string;
  score?: number;
  feedback?: string;
}

export interface StoredAnalysis {
  id: string;
  createdAt: string;
  jobType: string;
  overallScore: number;
  dimensions?: ScoreDimensions;
  summary: string;
  strengths: string[];
  weaknesses: string[];
  transcript: string;
  drillPlan?: DrillTask[];
  nextBestAction?: string;
}

export interface UsageStats {
  freeUsed: number;
  freeLimit: number;
  periodStart: string;
}

export interface ActionPlan {
  weeklyTasks: {
    day: string;
    task: string;
    description: string;
    estimatedMinutes: number;
  }[];
  focusAreas: string[];
  resources: {
    title: string;
    type: "article" | "video" | "practice" | "book";
    url?: string;
  }[];
}
