export type PressureMode = "gentle" | "standard" | "pressure" | "brutal";

export type PersonalityType = "allRounder" | "potential" | "balanced" | "logical" | "expressive" | "professional" | "architect" | "deepThinker";

export interface PressurePerformance {
  level: PressureMode;
  pressureScore: number;
  brokePoints: string[];
  recoveryAbility: string;
  weakestUnderPressure: string;
}

export interface FollowupAnalysis {
  totalFollowups: number;
  followupTypes: Record<string, number>;
  worstFollowupResponse: string;
  bestFollowupResponse: string;
}

export interface EmotionFeedback {
  confidenceLevel: number;
  stabilityScore: number;
  hesitationPoints: string[];
  vaguePoints: string[];
  interviewerImpression: string;
  confidenceAdvice: string;
}

export interface PersonaHistoryEntry {
  ts: number;
  type: PersonalityType;
  score: number;
  trigger: string;
}

export interface MemorySnapshot {
  ts: number;
  totalAnalyses: number;
  avgScore: number;
  weakDimensions: string[];
  strongDimensions: string[];
  personalityType: PersonalityType | null;
  topLossReasons: string[];
  lastTrainingAt: string | null;
}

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

export interface InterviewerConcernAnalysis {
  biggestConcern: string;
  concernKey: string;
  concernSource: string;
  riskyAnswerSnippets: string[];
  correctionAdvice: string;
  nextTrainingTask: string;
}

export interface RoleExpressionAdvice {
  roleKey: string;
  expressionTips: string[];
  starAdvice: string;
}

export interface AiUsageExpressionAdvice {
  hasAiCapabilitySignal: boolean;
  aiUsageTips: string[];
  aiTrainingRecommended: boolean;
}

export interface CompanyQuestionPattern {
  patternType: string;
  sourceCredibility: string;
  trainingQuestions: string[];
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
  interviewerConcernAnalysis?: InterviewerConcernAnalysis;
  roleExpressionAdvice?: RoleExpressionAdvice;
  aiUsageExpressionAdvice?: AiUsageExpressionAdvice;
  trendForecast?: TrendForecast;
  topLossReasons?: string[];
  trainingPlan?: TrainingPlan;
  shareCardCopy?: string;
  companyQuestionPattern?: CompanyQuestionPattern;
  pressurePerformance?: PressurePerformance;
  followupAnalysis?: FollowupAnalysis;
  emotionFeedback?: EmotionFeedback;
  roast?: string;
  jdBreakdown?: JDBreakdown;
  roleGapReport?: RoleGapReport;
  starStories?: StarStory[];
  weakPointReport?: WeakPointReport;
  companyProfile?: CompanyProfile;
  companyDebrief?: CompanyStyleDebrief;
  videoSession?: VideoSession;
  cameraFeedback?: CameraFeedback;
  videoRecap?: VideoRecapReport;
  avatarType?: CompanyStyleType;
  avatarMood?: AvatarMoodType;
  avatarState?: AvatarStateType;
  avatarFeedback?: AvatarFeedback;
  agentTrace?: AgentTrace[];
  orchestratorSummary?: string;
  keyAgentId?: AgentId;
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
  drillIndex?: number;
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
  followupType?: string;
  followupReason?: string;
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

export type UserSegment =
  | "new"
  | "activated"
  | "trained"
  | "returning"
  | "high_active"
  | "potential_paid"
  | "shared"
  | "churned"
  | "reactivated"
  | "paid";

export interface OnboardingState {
  step: number;
  completed: boolean;
  firstVisitAt: string;
  firstAnalysisAt?: string;
  firstTrainingAt?: string;
  firstShareAt?: string;
  lastActiveAt?: string;
}

export interface TaskProgress {
  date: string;
  tasksCompleted: number;
  tasksTotal: number;
  streakDays: number;
  activeDaysCount: number;
  lastActiveAt: string;
}

export interface ShareEvent {
  id: string;
  cardType: string;
  sharedAt: string;
  platform?: string;
}

export interface RecommendationRecord {
  id: string;
  type: "drill" | "mock" | "review" | "question";
  title: string;
  reason: string;
  createdAt: string;
  acted: boolean;
  actedAt?: string;
}

export interface GrowthSnapshot {
  date: string;
  totalReviews: number;
  avgScore: number;
  drillCount: number;
  streakDays: number;
  segment: UserSegment;
}

export interface RetentionEvent {
  type: "daily_checkin" | "task_complete" | "streak_milestone" | "return_prompt" | "nudge_dismissed";
  ts: number;
  meta?: Record<string, string | number>;
}

export interface FeedbackEntry {
  ts: number;
  understood: boolean;
  useful: boolean;
  continueUse: boolean;
  bestFeature: string;
  worstFeature: string;
}

export interface RejectionReport {
  id: string;
  company: string;
  round: string;
  questions: string;
  answers: string;
  feltWrong: string;
  result: {
    interviewerIntent: string;
    mostDangerousLine: string;
    exposedSignal: string;
    whyFailed: string;
    howToRedo: string;
    howToAvoid: string;
    shareCardCopy: string;
  };
  createdAt: string;
}

export interface JDBreakdown {
  positionName: string;
  companyDirection: string;
  requiredSkills: string[];
  bonusSkills: string[];
  coreResponsibilities: string[];
  interviewFocus: string[];
  mostValuedAbility: string;
  potentialRisks: string[];
  followUpDirections: string[];
  questionCategories: string[];
}

export interface RoleGapReport {
  matchedItems: string[];
  obviousGaps: string[];
  minorGaps: string[];
  highRiskGaps: string[];
  top3SkillsToBuild: string[];
  top3ImpactWeaknesses: string[];
  mostLikelyFailPoint: string;
  sprintReadiness: number;
  gapScore: number;
  nextStepPriority: string[];
}

export interface StarStory {
  type: "project" | "internship" | "behavioral" | "teamwork" | "problem_solving" | "adaptability" | "self_driven";
  situation: string;
  task: string;
  action: string;
  result: string;
  memorizableVersion: string;
  naturalVersion: string;
  followUpPoints: string[];
  challengePoints: string[];
  suggestedDetails: string[];
  suitableQuestionTypes: string[];
}

export interface WeakPointReport {
  top3WeakPoints: string[];
  reasons: string[];
  vulnerableQuestionTypes: string[];
  problematicAnswerPatterns: string[];
  prioritySkillsToBuild: string[];
  bestTrainingQuestions: string[];
  bestFollowUpQuestions: string[];
  bestPressureQuestions: string[];
  passRateImpactPoints: string[];
}

export type CompanyStyleType = "big_tech" | "startup" | "soe" | "foreign" | "tech_driven" | "business_driven" | "strict_pressure" | "casual";

export interface CompanyProfile {
  companyName: string;
  industry: string;
  styleType: CompanyStyleType;
  pressureLevel: number;
  questionTypes: string[];
  followUpStyle: string;
  focusPoints: string[];
  preferredAnswerStyle: string;
  weightsProjectDetail: boolean;
  weightsLogicExpression: boolean;
  weightsBusinessUnderstanding: boolean;
  weightsCultureFit: boolean;
  scoringWeights: {
    logic: number;
    expression: number;
    professionalism: number;
    structure: number;
    depth: number;
  };
  commonQuestions: string[];
  cultureKeywords: string[];
}

export interface CompanyStyleDebrief {
  companyStyle: string;
  companyFocusPoints: string[];
  companyRiskPoints: string[];
  styleMismatchPoints: string[];
  companySpecificQuestions: string[];
  companySpecificFollowUps: string[];
  companySpecificTrainingPlan: string[];
  companySpecificReformAdvice: string[];
  nextBestAction: string;
  confidenceNote: string;
}

export interface VideoSession {
  id: string;
  ts: number;
  duration: number;
  hasCamera: boolean;
  expressionScore: number;
  gazeScore: number;
  postureScore: number;
  confidenceScore: number;
  overallVideoScore: number;
}

export interface CameraFeedback {
  expressionStability: number;
  confidenceLevel: number;
  nervousnessLevel: number;
  presenceLevel: number;
  interviewerPerception: string;
  professionalTips: string[];
}

export interface VideoRecapReport {
  firstImpression: string;
  mostNervousMoment: string;
  mostDistractingAction: string;
  leastConfidentPart: string;
  scriptedParts: string[];
  authenticParts: string[];
  adjustmentAdvice: string[];
  nextBestAction: string;
  confidenceNote: string;
}

export type AvatarStateType = "welcome" | "questioning" | "challenging" | "approving" | "pressuring" | "summarizing" | "listening" | "thinking";

export type AvatarMoodType = "neutral" | "serious" | "friendly" | "stern" | "impressed" | "skeptical" | "encouraging";

export interface AvatarStyleConfig {
  styleType: CompanyStyleType;
  name: string;
  nameEn?: string;
  title: string;
  titleEn?: string;
  colorPrimary: string;
  colorSecondary: string;
  iconEmoji: string;
  toneStyle: string;
  paceStyle: string;
  followUpIntensity: number;
  debriefStyle: string;
}

export interface AvatarSession {
  ts: number;
  styleType: CompanyStyleType;
  state: AvatarStateType;
  mood: AvatarMoodType;
  tone: string;
  pressureLevel: number;
  companyName: string;
  score: number;
}

export type AgentId = "jd_breakdown" | "company_style" | "role_gap" | "star_story" | "question_gen" | "followup" | "pressure" | "debrief" | "training_plan" | "growth_profile" | "share_card" | "persona" | "video_feedback" | "orchestrator";

export interface AgentDefinition {
  id: AgentId;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  icon: string;
  color: string;
  inputFields: string[];
  outputFields: string[];
  enabled: boolean;
  order: number;
}

export interface AgentRun {
  id: string;
  agentId: AgentId;
  ts: number;
  durationMs: number;
  success: boolean;
  inputSummary: string;
  outputKeys: string[];
  error?: string;
}

export interface OrchestrationLog {
  id: string;
  ts: number;
  totalDurationMs: number;
  agentsRun: AgentId[];
  agentResults: Record<AgentId, { success: boolean; durationMs: number; keyInsight: string }>;
  orchestratorSummary: string;
  keyAgentId: AgentId;
}

export interface AgentTrace {
  agentId: AgentId;
  agentName: string;
  conclusion: string;
  isKeyInsight: boolean;
}

export interface AvatarFeedback {
  ts: number;
  styleType: CompanyStyleType;
  bestPerformanceStyle: string;
  worstPerformanceStyle: string;
  interviewerSummary: string;
  pressureStyleNote: string;
}

export interface InviteLink {
  code: string;
  createdAt: string;
  source: string;
  usedCount: number;
}

export interface ReferralLog {
  id: string;
  code: string;
  source: string;
  landedAt: string;
  activatedAt?: string;
  convertedAt?: string;
}

export interface AcquisitionSource {
  source: string;
  medium: string;
  campaign?: string;
  firstVisitAt: string;
  lastVisitAt: string;
  visitCount: number;
}

export interface UpgradeEvent {
  ts: number;
  plan: string;
  action: "view" | "click" | "intent";
  remainingFree: number;
}

export interface PaywallEvent {
  ts: number;
  trigger: string;
  remainingFree: number;
  dismissed: boolean;
}

export interface ReminderLog {
  ts: number;
  type: string;
  dismissed: boolean;
  acted: boolean;
}

export interface PMFSignal {
  ts: number;
  type: "activation" | "retention" | "referral" | "upgrade_intent" | "churn_risk" | "reactivation";
  detail: string;
}

export interface ABTestAssignment {
  testId: string;
  variant: string;
  assignedAt: string;
}

export interface PricingExperiment {
  ts: number;
  plan: string;
  price: string;
  variant: string;
  action: "view" | "click" | "dismiss";
}

export type MembershipTier = "free" | "pro_monthly" | "pro_yearly" | "sprint_pack" | "career_pro_monthly" | "career_pro_yearly";

export interface Subscription {
  tier: MembershipTier;
  startedAt: string;
  expiresAt: string;
  autoRenew: boolean;
  paymentMethod: "wechat" | "alipay" | "mock";
  orderId: string;
  status: "active" | "expired" | "cancelled";
}

export interface PaymentOrder {
  id: string;
  tier: MembershipTier;
  amount: number;
  currency: "CNY";
  method: "wechat" | "alipay" | "mock";
  status: "pending" | "paid" | "failed" | "cancelled" | "refunded";
  createdAt: string;
  paidAt?: string;
  expiredAt: string;
  tradeNo?: string;
  qrCodeUrl?: string;
  redirectUrl?: string;
}

export interface PaymentLog {
  ts: number;
  orderId: string;
  event: "checkout_start" | "payment_success" | "payment_fail" | "payment_cancel" | "subscription_active" | "subscription_expired" | "churn_risk";
  meta?: Record<string, string | number>;
}

export interface EntitlementState {
  unlimitedAnalysis: boolean;
  unlimitedTraining: boolean;
  advancedCompanyStyle: boolean;
  advancedDebrief: boolean;
  longTermProfile: boolean;
  videoAnalysis: boolean;
  advancedAvatar: boolean;
  deepAgentAnalysis: boolean;
  enhancedMemory: boolean;
  sprintFullAccess: boolean;
  roleTaskFullAccess: boolean;
  outcomeDeepAnalysis: boolean;
  monthlyLoopLimit: number;
  historyLimit: number;
  companyStyleLimit: number;
  pressureModeLimit: number;
  videoAnalysisLimit: number;
  avatarAdvancedLimit: number;
  monthlyAdvancedLimit: number;
  careerPro: boolean;
}

export interface PricingPlan {
  key: MembershipTier;
  name: string;
  price: number;
  originalPrice?: number;
  period: string;
  save?: string;
  highlight: boolean;
  badge?: string;
  features: string[];
  durationDays: number;
}

export interface MembershipProfile {
  tier: MembershipTier;
  joinedAt: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  totalPaid: number;
  totalOrders: number;
  onboardingCompleted: boolean;
  onboardingSteps: string[];
  churnRiskScore: number;
  lastActiveAt: string;
  renewalCount: number;
}

export interface SubscriptionLifecycleEvent {
  ts: number;
  type: "created" | "activated" | "renewed" | "expired" | "cancelled" | "downgraded" | "payment_failed" | "payment_retry" | "churn_risk_detected";
  tier: MembershipTier;
  meta?: Record<string, string | number>;
}

export interface RenewalReminder {
  ts: number;
  daysBeforeExpiry: number;
  dismissed: boolean;
  tier: MembershipTier;
}

export interface PaidUserTask {
  id: string;
  title: string;
  description: string;
  href: string;
  icon: string;
  completed: boolean;
  completedAt?: string;
  priority: number;
}

export interface MemberOnboardingStep {
  key: string;
  title: string;
  description: string;
  href: string;
  completed: boolean;
}

export type AuthProvider = "phone" | "wechat" | "apple" | "anonymous";

export interface UserIdentity {
  provider: AuthProvider;
  providerId: string;
  phone?: string;
  nickname?: string;
  avatar?: string;
  boundAt: string;
}

export interface User {
  id: string;
  displayName: string;
  avatar?: string;
  phone?: string;
  email?: string;
  identities: UserIdentity[];
  isAnonymous: boolean;
  createdAt: string;
  lastLoginAt: string;
  anonymousId?: string;
}

export interface LoginSession {
  userId: string;
  token: string;
  provider: AuthProvider;
  createdAt: string;
  expiresAt: string;
  deviceInfo?: string;
}

export interface AccountLinkLog {
  ts: number;
  action: "link" | "unlink" | "login" | "logout" | "register" | "anonymous_upgrade";
  provider: AuthProvider;
  meta?: Record<string, string>;
}

export interface SyncLog {
  ts: number;
  action: "upload" | "download" | "merge" | "conflict";
  dataType: string;
  recordCount: number;
  meta?: Record<string, string>;
}

export interface PricingRule {
  tier: MembershipTier;
  monthlyLoopLimit: number;
  monthlyAdvancedLimit: number;
  price: number;
  period: string;
  durationDays: number;
}

/** Provider instance id；同类型可保存多个连接，因此不再限制为固定厂商枚举。 */
export type ProviderId = string;
export type CapabilityType = "text" | "multimodal" | "speech";
export type TaskType = "analysis" | "reanalysis" | "jd_breakdown" | "role_gap" | "star_story" | "question_gen" | "followup" | "mock_interview" | "pressure_interview" | "company_style" | "rejection_debrief" | "weak_points" | "action_plan" | "match_analysis" | "video_analysis" | "camera_feedback" | "avatar_analysis" | "orchestration" | "growth" | "sprint_plan" | "role_task" | "outcome_analysis";

export interface AIProvider {
  id: ProviderId;
  name: string;
  capabilities: CapabilityType[];
  enabled: boolean;
  defaultModel: string;
  fastModel: string;
  deepModel: string;
  fallbackModel: string;
  proModel: string;
  flashModel: string;
}

export interface ModelRoute {
  taskType: TaskType;
  primary: ProviderId;
  fallback?: ProviderId;
  capability: CapabilityType;
}

export interface ProviderMeta {
  providerId: ProviderId;
  model: string;
  modelTier?: "flash" | "pro";
  isFallback: boolean;
  routeReason: string;
  multimodalProvider?: ProviderId;
  speechProvider?: string;
  modelCostEstimate?: number;
  confidenceNote?: string;
}

export interface ModelCostLog {
  ts: number;
  taskType: TaskType;
  providerId: ProviderId;
  model: string;
  modelTier?: "flash" | "pro";
  isFallback: boolean;
  tokensUsed?: { prompt: number; completion: number; total: number };
  estimatedCostCNY: number;
  latencyMs: number;
  success: boolean;
  routeReason: string;
  userId?: string;
  requestId?: string;
  endpoint?: string;
  errorCode?: string;
}

export interface SpeechProviderConfig {
  id: string;
  name: string;
  nameEn: string;
  type: "transcribe" | "speak";
  isAvailable: boolean;
  isDefault: boolean;
}

export interface SprintMustPractice {
  question: string;
  whyPriority: string;
  interviewerFocus: string;
  commonMistakes: string;
  answerStructure: string;
  followUpQuestions: string[];
  mockInterviewTopic: string;
}

export interface SprintProjectRisk {
  riskPoint: string;
  likelyFollowUp: string;
  easyToFail: string;
  suggestedEvidence: string;
  starStructure: string;
}

export interface SprintSelfIntro {
  zhVersion: string;
  enVersion: string;
  structureNote: string;
  commonIssues: string[];
}

export interface SprintReverseQuestion {
  question: string;
  category: string;
  whyGood: string;
}

export interface SprintChecklistItem {
  item: string;
  category: string;
  done: boolean;
}

export interface SprintPressureFollowUp {
  question: string;
  purpose: string;
  strategy: string;
}

export interface SprintTrainingTask {
  task: string;
  type: string;
  estimatedMinutes: number;
}

export interface SprintPlanResult {
  sprintSummary: string;
  mustPracticeQuestions: SprintMustPractice[];
  projectRiskPoints: SprintProjectRisk[];
  selfIntroduction: SprintSelfIntro;
  reverseQuestions: SprintReverseQuestion[];
  preInterviewChecklist: SprintChecklistItem[];
  pressureFollowUps: SprintPressureFollowUp[];
  sprintTrainingTasks: SprintTrainingTask[];
  estimatedPrepTime: string;
  nextBestAction: string;
  confidenceNote: string;
  recordId?: string;
  isPreview?: boolean;
  companyStyleRef?: string;
  concernRef?: string;
  rolePackRef?: string;
  sourceCredibility?: string;
}

export interface RoleTaskScoreDimension { score: number; evidence: string; deduction: string; improvement: string; }
export interface RoleTaskScores { problemUnderstanding: RoleTaskScoreDimension; structuredThinking: RoleTaskScoreDimension; roleExpertise: RoleTaskScoreDimension; dataAwareness: RoleTaskScoreDimension; riskAwareness: RoleTaskScoreDimension; communication: RoleTaskScoreDimension; aiCollaboration: RoleTaskScoreDimension; }
export interface EvidenceCard { role: string; scenario: string; highlights: string[]; starStory: string; missingEvidence: string[]; resumeLine: string; reverseQuestionPrep: string; nextTrainingAdvice: string; }
export interface RoleTaskResultData { scores: RoleTaskScores; totalScore: number; biggestConcern: string; concernSource: string; riskySnippets: string[]; correctionAdvice: string; evidenceCard: EvidenceCard; improvementPlan: string[]; nextTrainingTasks: string[]; confidenceNote: string; recordId?: string; isPreview?: boolean; }

export type InterviewOutcomeStatus = "pending" | "next_round" | "offer" | "rejected" | "withdrawn" | "no_response" | "closed";

export interface OutcomeAnalysisResult {
  outcomeSummary: string;
  likelySuccessFactors: string[];
  likelyRejectionReasons: string[];
  interviewerConcerns: string[];
  riskyAnswerSnippets: string[];
  nextRoundPreparation: string[];
  offerDecisionChecklist: string[];
  salaryNegotiationPrep: string;
  nextTrainingPlan: string[];
  growthUpdate: Record<string, unknown>;
  confidenceNote: string;
  recordId?: string;
  isPreview?: boolean;
}

export interface JobSearchStats {
  totalInterviews: number;
  pendingCount: number;
  nextRoundCount: number;
  offerCount: number;
  rejectedCount: number;
  noResponseCount: number;
  withdrawnCount: number;
  topRejectionReasons: string[];
  topTrainingDirection: string;
  recentOutcomes: InterviewOutcomeSummary[];
}

export interface InterviewOutcomeSummary {
  id: string;
  company: string;
  role: string;
  outcome: string;
  interviewRound: string;
  createdAt: string;
}
