import { Channel, invoke } from "@tauri-apps/api/core";
import {
  COMMANDS,
  type CoachView, type CoachAction, type ReportSource, type ProviderPurpose,
  validateWorkspaceSession,
  type Accent,
  type AccentPreference,
  type AppError,
  type AppErrorCode,
  type AppInfo,
  type HealthReport,
  type LocalePreference,
  type ThemePreference,
  type WindowLayout,
  type WorkspaceSession,
  type WorkspaceSessionLoad,
  type WorkspaceSessionStatus,
} from "@mianjingbao/contracts";

/**
 * 类型化 IPC Client —— 前端访问 Rust 服务的唯一入口。
 *
 * - 不做业务规则；只负责 invoke、错误归一、类型约束与**运行时 guard**。
 * - 浏览器直接打开（无 Tauri）时返回明确的 PLATFORM_ERROR，不静默伪造数据。
 * - 禁止在此拼接 SQL、读取文件或密钥。
 */

export const dictation = {
  start: (token:number,language:string,receive:(value:{status:number;text:string})=>void) => {
    const events = new Channel<{status:number;text:string}>();
    events.onmessage = receive;
    return call<void>(COMMANDS.beginDictation, {token,language,events});
  },
  end: (token:number,discard:boolean) => call<void>(COMMANDS.endDictation, {token,discard}),
};

export const desktopFiles = {
  choose: (kind: "folder" | "legacy" | "backup" | "restore") =>
    call<string | null>(COMMANDS.pickLocalPath, {kind}),
  export: (title: string, markdown: string) => call<boolean>(COMMANDS.exportMarkdown, {title, markdown}),
  reveal: (id: string) => call<void>(COMMANDS.revealReport, {id}),
};

export interface CoachMemory {
  item: MemoryItem;
  valid: boolean;
  resumeId: string | null;
  resumeVersion: string | null;
  quote: string | null;
  sources: {id: string; kind: string; taskId: string; question: string | null; answer: string | null; time: string}[];
}

export const coachIpc = {
  temporary: (input:{requestId:string; providerId:string; question:string; answer:string; language:string}) =>
    call<{question:string;feedback:string}>(COMMANDS.privatePractice,{input}),
  memories: ({libraryId,caseId,revision}: CoachView,query:string,offset:number,unassigned:boolean) =>
    call<CoachMemory[]>(COMMANDS.coachMemories, {input:{libraryId,caseId,revision,query,offset,unassigned}}),
  sources: (reportId: string) => call<ReportSource[]>(COMMANDS.coachSources, {reportId}),
  view: (caseId?: string, query?: string) =>
    call<CoachView>(COMMANDS.coachView, { caseId, query }),
  change: ({libraryId, caseId, revision}: CoachView, action: CoachAction) =>
    call<string | null>(COMMANDS.coachAction, { input: { libraryId, caseId, revision, action } }),
  purposes: (providerId: string, endpoint: string) =>
    call<ProviderPurpose[]>(COMMANDS.providerPurposes, {providerId, endpoint}),
};

export class IpcError extends Error {
  readonly code: AppErrorCode;
  readonly requestId?: string;
  readonly details?: AppError["details"];

  constructor(error: AppError) {
    super(error.message);
    this.name = "IpcError";
    this.code = error.code;
    this.requestId = error.requestId;
    this.details = error.details;
  }
}

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    throw new IpcError({
      code: "PLATFORM_ERROR",
      message: "当前不在桌面运行环境中（浏览器预览模式）。请使用 Tauri 启动。",
    });
  }
  try {
    // Rust 侧返回 Result<T, AppError>：成功直接是 T，失败以 AppError 形状 reject。
    return await invoke<T>(command, args);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && "message" in err) {
      const appError = err as AppError;
      throw new IpcError({
        code: appError.code,
        message: appError.message,
        requestId: appError.requestId,
        details: appError.details,
      });
    }
    throw new IpcError({
      code: "INTERNAL_ERROR",
      message: "桌面服务调用失败，请重试。",
    });
  }
}

/* ------------------------------------------------------- 运行时校验（IPC-04） */

const SESSION_STATUSES: readonly string[] = [
  "ok",
  "recovered_missing",
  "recovered_corrupt",
  "recovered_unsupported_version",
];

function invalid(message: string): IpcError {
  return new IpcError({ code: "WORKSPACE_INVALID", message });
}

/** 只接受契约内的字段；非法响应直接拒绝，不让它进入 store。 */
export function guardWorkspaceSessionLoad(value: unknown): WorkspaceSessionLoad {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid("工作区会话响应格式无效。");
  }
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (typeof status !== "string" || !SESSION_STATUSES.includes(status)) {
    throw invalid("工作区会话状态值无效。");
  }
  if (typeof record.readOnly !== "boolean") {
    throw invalid("工作区会话只读标记无效。");
  }
  const parsed = validateWorkspaceSession(record.session);
  if (!parsed.ok) {
    throw invalid(`工作区会话内容无效：${parsed.reason}（${parsed.field}）`);
  }
  return {
    session: parsed.session,
    status: status as WorkspaceSessionStatus,
    readOnly: record.readOnly,
  };
}

export function guardWorkspaceSession(value: unknown): WorkspaceSession {
  const parsed = validateWorkspaceSession(value);
  if (!parsed.ok) {
    throw invalid(`工作区会话写入响应无效：${parsed.reason}（${parsed.field}）`);
  }
  return parsed.session;
}

const preferenceWrites = new Set<Promise<unknown>>();

function writePreference<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const write = call<T>(command, args);
  preferenceWrites.add(write);
  const remove = () => { preferenceWrites.delete(write); };
  void write.then(remove, remove);
  return write;
}

export async function drainPreferenceWrites(): Promise<void> {
  while (preferenceWrites.size > 0) {
    const writes = await Promise.allSettled(preferenceWrites);
    const failed = writes.find((write) => write.status === "rejected");
    if (failed) throw failed.reason;
  }
}

export const ipc = {
  appInfo: () => call<AppInfo>(COMMANDS.appInfo),
  health: () => call<HealthReport>(COMMANDS.health),
  getTheme: () => call<ThemePreference>(COMMANDS.getTheme),
  setTheme: (mode: ThemePreference["mode"]) => writePreference<ThemePreference>(COMMANDS.setTheme, { mode }),
  getLocale: () => call<LocalePreference>(COMMANDS.getLocale),
  setLocale: (locale: LocalePreference["locale"]) => writePreference<LocalePreference>(COMMANDS.setLocale, { locale }),
  getAccent: () => call<AccentPreference>(COMMANDS.getAccent),
  setAccent: (accent: Accent) => writePreference<AccentPreference>(COMMANDS.setAccent, { accent }),
  getWindowLayout: () => call<WindowLayout>(COMMANDS.getWindowLayout),
  setWindowLayout: (layout: WindowLayout) => writePreference<WindowLayout>(COMMANDS.setWindowLayout, { layout }),

  async getWorkspaceSession(): Promise<WorkspaceSessionLoad> {
    return guardWorkspaceSessionLoad(await call<unknown>(COMMANDS.getWorkspaceSession));
  },
  setSidebarCollapsed: (sidebarCollapsed: boolean) =>
    writePreference<WindowLayout>("set_sidebar_collapsed", { sidebarCollapsed }),
  pendingWindowClose: () => call<number | null>("pending_window_close"),
  completeWindowClose: (id: number, allow: boolean) =>
    call<void>("complete_window_close", { id, allow }),

  async setWorkspaceSession(session: WorkspaceSession, expected?: WorkspaceSession): Promise<WorkspaceSession> {
    return guardWorkspaceSession(
      await call<unknown>(COMMANDS.setWorkspaceSession, { session, expected }),
    );
  },
};

/* ------------------------------------------------------------ G4 业务类型 */

export interface ResumeSummary {
  id: string;
  title: string;
  isDefault: boolean;
  updatedAt: string;
  deletedAt?: string | null;
  excerpt: string;
}

export interface Resume {
  id: string;
  title: string;
  content: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface PreparationCase {
  id: string;
  resumeId?: string | null;
  jdId?: string | null;
  company: string;
  role: string;
  status: string;
  currentStage: string;
  latestAnalysisId: string;
  currentTaskId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface CreateCaseInput {
  resumeId?: string | null;
  jdId?: string | null;
  company: string;
  role: string;
}

export interface UpdateCaseInput {
  id: string;
  resumeId?: string | null;
  jdId?: string | null;
  company: string;
  role: string;
  status: string;
  currentStage: string;
  expectedUpdatedAt?: string | null;
}

export interface JobDescriptionSummary {
  id: string;
  company: string;
  position: string;
  location?: string | null;
  category: string;
  updatedAt: string;
  deletedAt?: string | null;
  excerpt: string;
}

export interface JobDescription {
  id: string;
  company: string;
  position: string;
  location?: string | null;
  category: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface AnalysisDimension {
  dimension: string;
  score: number;
  weight: number;
  evidence: string;
}

export interface Analysis {
  id: string;
  resumeId?: string | null;
  jdId?: string | null;
  caseId?: string | null;
  overallScore: number;
  scoreSource: string;
  scoringEngineVersion: string;
  rubricKey: string;
  rubricVersion: string;
  summary: string;
  transcript: string;
  nextBestAction: string;
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  perQuestion: unknown;
  drillPlan: unknown;
  dimensions: AnalysisDimension[];
  modelProviderId: string;
  modelName: string;
  promptVersion: string;
  outputStatus: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface AnalysisSummary {
  id: string;
  resumeId?: string | null;
  jdId?: string | null;
  overallScore: number;
  scoreSource: string;
  summary: string;
  createdAt: string;
  deletedAt?: string | null;
}

export interface Draft {
  id: string;
  kind: string;
  entityId: string;
  content: Record<string, unknown>;
  version: number;
  updatedAt: string;
}

export interface ReportSummary {
  id: string;
  kind: string;
  sourceId: string;
  title: string;
  status: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface ReportDocument {
  id: string;
  kind: string;
  sourceId: string;
  title: string;
  fileName: string;
  markdown: string;
  revision: string;
  generatedRevision: string;
  sourceRoute: string;
  relatedLinks: unknown;
  status: string;
  titleCustomized: boolean;
  userEditedAt?: string | null;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  fileSha256?: string | null;
  fileBytes?: number | null;
  externalModified: boolean;
}

export interface HistoryRecord {
  id: string;
  recordType: string;
  title: string;
  summary: string;
  score: number;
  detail: unknown;
  analysisId?: string | null;
  createdAt: string;
}

export interface SearchHit {
  kind: string;
  entityId: string;
  title: string;
  excerpt: string;
  updatedAt?: string | null;
}

export interface LibraryCounts {
  resumes: number;
  jobDescriptions: number;
  analyses: number;
  interviews: number;
  trainingTasks: number;
  reports: number;
  history: number;
  evidence: number;
  memories: number;
}

export interface LibraryStatus {
  status: string;
  libraryId?: string | null;
  libraryName?: string | null;
  libraryDirectory?: string | null;
  databasePath?: string | null;
  schemaVersion: number;
  ownerId?: string | null;
  counts: LibraryCounts;
  migration?: unknown;
  sourceDiverged: boolean;
  checkedAt: string;
}

export interface LibraryRecord {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt?: string | null;
  active: boolean;
  exists: boolean;
  available: boolean;
}

export interface LibraryListView {
  libraries: LibraryRecord[];
  activeId?: string | null;
  registryError?: string | null;
}

export interface LibraryPathInput {
  name: string;
  path: string;
  switchTo: boolean;
}

export interface SwitchLibraryResult {
  libraryId: string;
  name: string;
  path: string;
  sessionRestored: boolean;
  sessionError?: string | null;
  registrySaved: boolean;
  requiresReload: boolean;
}

export interface LibraryMutationResult {
  library: LibraryRecord;
  switched: boolean;
  switchResult?: SwitchLibraryResult | null;
  warnings: string[];
}

export interface AuditFilter {
  from?: string | null;
  to?: string | null;
  status?: string | null;
  search?: string | null;
  kind?: string | null;
  limit?: number;
  offset?: number;
}

export interface AgentRunSummary {
  id: string;
  status: string;
  modelProviderId: string;
  modelName: string;
  createdAt: string;
  completedAt?: string | null;
  toolCallCount: number;
  okCount: number;
  deniedCount: number;
  errorCount: number;
  stale: boolean;
}

export interface AgentToolCallView {
  id: string;
  toolName: string;
  status: string;
  denialCode?: string | null;
  errorCode?: string | null;
  evidenceCount: number;
  createdAt: string;
}

export interface AgentMemoryView {
  id: string;
  layer: string;
  kind: string;
  status: string;
  evidenceCount: number;
  updatedAt: string;
}

export interface AuditRecommendationView {
  id: string;
  kind: string;
  targetId: string;
  status: string;
}

export interface AgentRunDetail {
  run: AgentRunSummary;
  calls: AgentToolCallView[];
  memories: AgentMemoryView[];
  recommendation?: AuditRecommendationView | null;
}

export interface AuditEventView {
  id: string;
  kind: string;
  subjectKind: string;
  subjectId: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface FeedbackRecord {
  id: string;
  understood: boolean;
  useful: boolean;
  comment: string;
  status: string;
  severity: string;
  sourcePage: string;
  createdAt: string;
}

export interface SubmitFeedbackInput {
  submissionId?: string;
  understood: boolean;
  useful: boolean;
  comment: string;
  sourcePage: string;
}

/* --------------------------------------------------------- F24 今日任务 */

export type MissionStepKind = "training" | "review" | "mock" | "prep";
export type MissionStepStatus = "pending" | "done" | "skipped";

export interface MissionStep {
  id: string;
  missionId: string;
  sort: number;
  title: string;
  description: string;
  kind: MissionStepKind;
  taskId: string;
  status: MissionStepStatus;
  meta: unknown;
  createdAt: string;
}

export interface Mission {
  id: string;
  date: string;
  title: string;
  summary: string;
  status: "active" | "completed";
  completion: number;
  meta: unknown;
  createdAt: string;
  updatedAt: string;
  steps: MissionStep[];
}

export interface MissionStepInput {
  id?: string | null;
  title: string;
  description: string;
  kind: MissionStepKind;
  taskId: string;
  status: MissionStepStatus;
}

export interface SaveMissionInput {
  date: string;
  title: string;
  summary: string;
  steps: MissionStepInput[];
}

/* --------------------------------------------------------- F31 职业目标 */

export interface CareerGoal {
  id: string;
  targetRole: string;
  targetCompany: string;
  targetIndustry: string;
  deadline?: string | null;
  status: "active" | "completed" | "paused" | "archived";
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveCareerGoalInput {
  id?: string | null;
  targetRole: string;
  targetCompany: string;
  targetIndustry: string;
  deadline?: string | null;
  status: "active" | "completed" | "paused" | "archived";
  notes: string;
}

export interface DailyCoachSuggestion {
  id: string;
  date: string;
  reason: string;
  source: "local";
  evidenceIds: string[];
  goal?: { id: string; targetRole: string; targetCompany: string } | null;
  trainingTaskId?: string | null;
}

/* ------------------------------------------- F27–F33 / F43 / F47–F51 资产 */

export interface SprintPlan {
  id: string;
  company: string;
  role: string;
  summary: string;
  status: "draft" | "active" | "completed" | "archived";
  plan: unknown;
  legacySource: string;
  createdAt: string;
  updatedAt: string;
}

export interface GenerateSprintInput {
  providerId: string;
  requestId: string;
  company: string;
  role: string;
  biggestWorry: string;
  interviewTime: string;
}

export interface GenerateDebriefInput {
  providerId: string;
  requestId: string;
  company: string;
  role: string;
  round: string;
  material: string;
  evidenceIds: string[];
}

export interface GenerateCompanyInput {
  providerId: string;
  requestId: string;
  companyName: string;
  industry: string;
  material: string;
}

export interface SaveSprintInput {
  id?: string | null;
  company: string;
  role: string;
  summary: string;
  status: SprintPlan["status"];
  plan?: unknown;
}

export interface InterviewOutcome {
  id: string;
  company: string;
  role: string;
  round: string;
  outcome: string;
  summary: string;
  detail: unknown;
  legacySource: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveOutcomeInput {
  id?: string | null;
  company: string;
  role: string;
  round: string;
  outcome: string;
  summary: string;
  detail?: unknown;
}

export interface FailureDebrief {
  id: string;
  company: string;
  role: string;
  round: string;
  result: string;
  summary: string;
  detail: unknown;
  legacySource: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveDebriefInput {
  id?: string | null;
  company: string;
  role: string;
  round: string;
  result: string;
  summary: string;
  detail?: unknown;
}

export interface EvidenceOption {
  id: string;
  taskId: string;
  dimension: string;
  score: number;
  createdAt: string;
}

export interface RoleTask {
  id: string;
  roleKey: string;
  taskType: string;
  title: string;
  difficulty: string;
  detail: unknown;
  legacySource: string;
  builtin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RoleTaskDimensionScore {
  dimension: string;
  score: number;
  evidence: string;
  deduction: string;
  improvement: string;
}

export interface RoleTaskEvidenceCard {
  role: string;
  scenario: string;
  highlights: string[];
  starStory: string;
  missingEvidence: string[];
  resumeLine: string;
  reverseQuestionPrep: string;
  nextTrainingAdvice: string;
}

export interface RoleTaskResult {
  id: string;
  roleTaskId: string;
  roleTaskTitle: string;
  roleKey: string;
  trainingTaskId: string;
  totalScore: number;
  dimensions: RoleTaskDimensionScore[];
  biggestConcern: string;
  concernSource: string;
  riskySnippets: string[];
  correctionAdvice: string;
  evidenceCard: RoleTaskEvidenceCard;
  improvementPlan: string[];
  nextTrainingTasks: string[];
  confidenceNote: string;
  followUpAnswers: string[];
  providerId: string;
  modelId: string;
  rubricKey: string;
  rubricVersion: string;
  requestId: string;
  createdAt: string;
}

export interface EvaluateRoleTaskInput {
  taskId: string;
  answer: string;
  followUpAnswers?: string[];
  providerId: string;
  requestId: string;
  locale?: string;
}

export interface RoleTaskEvaluationOutcome {
  task: TrainingTask;
  result: RoleTaskResult;
}

export interface RoleGapResult {
  matchedEvidence?: { resumeQuote: string; jdQuote: string }[];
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

export interface RoleGapRecord {
  id: string;
  resumeId: string;
  jdId: string;
  resumeSha256: string;
  jdSha256: string;
  result: RoleGapResult;
  sourceType: string;
  confidence: string;
  lastVerifiedAt: string | null;
  providerId: string;
  modelId: string;
  promptVersion: string;
  requestId: string;
  sourceStatus: string;
  createdAt: string;
}

export interface JdBreakdownResult {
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

export interface JdBreakdownRecord {
  id: string;
  jdId: string;
  jdSha256: string;
  jdExcerpt: string;
  result: JdBreakdownResult;
  sourceType: string;
  confidence: string;
  lastVerifiedAt: string | null;
  providerId: string;
  modelId: string;
  promptVersion: string;
  requestId: string;
  sourceStatus: string;
  createdAt: string;
}

export interface RunRoleGapInput {
  requestId: string;
  resumeId: string;
  jdId: string;
  providerId: string;
  locale?: string;
}

export interface RunJdBreakdownInput {
  requestId: string;
  jdId?: string;
  jdText?: string;
  providerId: string;
  locale?: string;
}

export interface CompanyProfile {
  id: string;
  companyName: string;
  industry: string;
  credibility: string;
  detail: unknown;
  legacySource: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveCompanyInput {
  id?: string | null;
  companyName: string;
  industry: string;
  credibility: string;
  detail?: unknown;
}

export interface StarStory {
  id: string;
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  tags: string[];
  source: string;
  legacySource: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveStarStoryInput {
  id?: string | null;
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  tags: string[];
  source: string;
}

export interface GenerateStarInput {
  providerId: string;
  requestId: string;
  material: string;
  targetRole: string;
}

export interface ReadinessSnapshot {
  id: string;
  totalScore: number;
  level: string;
  detail: unknown;
  createdAt: string;
}

export interface LegacyLocalImport {
  id: string;
  kind: string;
  fileName: string;
  sha256: string;
  payload: unknown;
  importedAt: string;
}

export interface ImportLegacyLocalInput {
  kind: string;
  fileName: string;
  payload: unknown;
}

export type InsightRange = 30 | 90 | null;

export interface ActivityInsights {
  segment: string | null;
  firstRecordedDay: string | null;
  lastRecordedDay: string | null;
  activeDays: number;
  reviews: number;
  drills: number;
  interviews: number;
  returns: { day: number; status: string }[];
  archivedSegments: { day: string; segment: string }[];
  archivedActivity: { day: string; eventType: string; count: number }[];
  invalidArchiveRecords: number;
}

export interface ProgressInsights {
  achievements: {
    id: string; progress: number; target: number; unlockedOn: string | null; archivedUnlock: string | null;
  }[];
  archivedUsage: { month: string; observedMin: number; observedMax: number }[];
  invalidArchiveRecords: number;
  usage: {
    id: string; taskType: string; model: string; providerId: string;
    promptTokens: number | null; completionTokens: number | null; totalTokens: number | null;
    estimatedCostCny: number | null; requestCount: number | null; usageStatus: string; success: boolean;
    createdAt: string;
  }[];
  totalRecords: number;
  pageSize: number;
}

/* --------------------------------------------------------- F38 文件导入 */

export interface ParsedImportFile {
  fileName: string;
  extension: string;
  text: string;
  chars: number;
  bytes: number;
  truncated: boolean;
}

/* --------------------------------------------------------- F37 事件日志 */

export interface EventLogEntry {
  id: string;
  event: string;
  meta: unknown;
  createdAt: string;
}

export interface EventLogFilter {
  event?: string;
  search?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface EventLogExport {
  path: string;
  bytes: number;
  sha256: string;
  count: number;
}

export interface AuditSummary {
  runs: number;
  runningRuns: number;
  failedRuns: number;
  deniedCalls: number;
  memories: number;
  candidateMemories: number;
  events: number;
  lastEventAt?: string | null;
}

export interface ImportOutcome {
  status: string;
  sourcePath: string;
  sourceSha256: string;
  targetPath: string;
  targetSha256: string;
  targetBytes: number;
  elapsedMs: number;
  sourceCounts: Record<string, number>;
  importedCounts: Record<string, number>;
  targetCounts: Record<string, number>;
  reportFiles: number;
  ftsCounts: Record<string, number>;
  integrityCheck: string;
  foreignKeyViolations: number;
}

export interface ObjectResolution {
  status: "VALID" | "CONFIRMED_DELETED" | "TEMPORARILY_UNAVAILABLE" | "STORAGE_UNAVAILABLE" | "READ_ERROR";
  kind: string;
  entityId: string;
  title?: string | null;
  route?: string | null;
  detail?: string | null;
}

export interface BackupPreview {
  manifestSha256: string;
  formatVersion: number;
  appVersion: string;
  createdAt: string;
  schemaVersion: number;
  databaseBytes: number;
  reportCount: number;
  assetCount: number;
  credentialsIncluded: boolean;
  workspaceIncluded: boolean;
  counts: LibraryCounts;
  structureValid: boolean;
}

export interface BackupSummary {
  manifestSha256: string;
  path: string;
  bytes: number;
  sha256: string;
  schemaVersion: number;
  reportCount: number;
  assetCount: number;
  credentialsIncluded: boolean;
  workspaceIncluded: boolean;
  counts: LibraryCounts;
}

export interface CreateBackupInput {
  destPath: string;
  includeCredentials: boolean;
  passphrase?: string;
}

export interface RestoreBackupInput {
  expectedManifest: string;
  backupPath: string;
  targetDir?: string;
  allowReplace: boolean;
  passphrase?: string;
  restoreCredentials: boolean;
}

export interface RestoreOutcome {
  targetDir: string;
  databaseFile: string;
  counts: LibraryCounts;
  reportCount: number;
  credentialsRestored: boolean;
  workspaceRestored: boolean;
  workspaceRestoreError?: string;
  preRestoreDir?: string | null;
  switchedCurrentLibrary: boolean;
}

export interface GrowthSnapshot {
  id: string;
  period: string;
  overallScore?: number | null;
  dimensions: unknown;
  evidenceCount: number;
  createdAt: string;
}

export interface GenerationSkip {
  skillKey: string;
  reason: string;
}

export interface GenerateTasksOutcome {
  created: TrainingTask[];
  skipped: GenerationSkip[];
}

export interface ProviderCapabilities {
  jsonMode: boolean;
  stream: boolean;
  usage: boolean;
  temperature: boolean;
  thinking: boolean;
  maxCompletionTokens: boolean;
}

export interface ProviderPresetView {
  id: string;
  label: string;
  protocol: "openai" | "anthropic";
  networkScope: "local" | "cloud" | "custom";
  baseUrl: string;
  defaultModel: string;
  proModel?: string | null;
  capabilities: ProviderCapabilities;
  requiresKey: boolean;
}

export interface ProviderConfig {
  providerId: string;
  baseUrl: string;
  model: string;
  networkScope?: string | null;
  enabled: boolean;
  cloudConsent: boolean;
}

export interface AiSettings {
  mode: "local_only" | "hybrid";
  activeProvider?: string | null;
  providers: ProviderConfig[];
  hasKeys: string[];
}

export interface RunAnalysisInput {
  requestId: string;
  resumeId: string;
  jdId: string;
  providerId: string;
  caseId?: string | null;
}

export interface CreateResumeInput {
  title: string;
  content: string;
  isDefault?: boolean;
}

export interface UpdateResumeInput {
  id: string;
  title: string;
  content: string;
  isDefault: boolean;
  expectedUpdatedAt?: string | null;
}

export interface CreateJobDescriptionInput {
  company: string;
  position: string;
  location?: string | null;
  category: string;
  content: string;
}

export interface UpdateJobDescriptionInput {
  id: string;
  company: string;
  position: string;
  location?: string | null;
  category: string;
  content: string;
  expectedUpdatedAt?: string | null;
}

interface ListQuery {
  includeDeleted?: boolean;
  limit?: number;
}

/* --------------------------------------------------------- G4 业务 IPC */

export const businessIpc = {
  resumes: {
    list: (query: ListQuery = {}) => call<ResumeSummary[]>("list_resumes", { query }),
    get: (id: string) => call<Resume>("get_resume", { id }),
    create: (input: CreateResumeInput) => call<Resume>("create_resume", { input }),
    update: (input: UpdateResumeInput) => call<Resume>("update_resume", { input }),
    remove: (id: string) => call<void>("delete_resume", { id }),
    restore: (id: string) => call<Resume>("restore_resume", { id }),
    setDefault: (id: string) => call<Resume>("set_default_resume", { id }),
  },
  jobDescriptions: {
    list: (query: ListQuery = {}) => call<JobDescriptionSummary[]>("list_job_descriptions", { query }),
    get: (id: string) => call<JobDescription>("get_job_description", { id }),
    create: (input: CreateJobDescriptionInput) => call<JobDescription>("create_job_description", { input }),
    update: (input: UpdateJobDescriptionInput) => call<JobDescription>("update_job_description", { input }),
    remove: (id: string) => call<void>("delete_job_description", { id }),
    restore: (id: string) => call<JobDescription>("restore_job_description", { id }),
  },
  cases: {
    list: (query: ListQuery = {}) => call<PreparationCase[]>("list_cases", { query }),
    get: (id: string) => call<PreparationCase>("get_case", { id }),
    create: (input: CreateCaseInput) => call<PreparationCase>("create_case", { input }),
    update: (input: UpdateCaseInput) => call<PreparationCase>("update_case", { input }),
    remove: (id: string) => call<void>("delete_case", { id }),
    restore: (id: string) => call<PreparationCase>("restore_case", { id }),
  },
  drafts: {
    get: (kind: string, entityId: string) =>
      call<Draft | null>("get_draft", { kind, entityId }),
    save: (kind: string, entityId: string, content: Record<string, unknown>, expectedVersion?: number) =>
      call<Draft>("save_draft", { input: { kind, entityId, content, expectedVersion } }),
    discard: (kind: string, entityId: string, expectedVersion?: number) =>
      call<void>("discard_draft", { kind, entityId, expectedVersion: expectedVersion ?? null }),
  },
  analyses: {
    run: (input: RunAnalysisInput) => call<Analysis>("run_analysis", { input }),
    cancel: (requestId: string) => call<boolean>("cancel_analysis", { requestId }),
    list: (query: ListQuery = {}) => call<AnalysisSummary[]>("list_analyses", { query }),
    get: (id: string) => call<Analysis>("get_analysis", { id }),
    remove: (id: string) => call<void>("delete_analysis", { id }),
  },
  gap: {
    runRoleGap: (input: RunRoleGapInput) => call<RoleGapRecord>("run_role_gap", { input }),
    runJdBreakdown: (input: RunJdBreakdownInput) =>
      call<JdBreakdownRecord>("run_jd_breakdown", { input }),
    roleGaps: (limit = 50) => call<RoleGapRecord[]>("list_role_gaps", { limit }),
    getRoleGap: (id: string) => call<RoleGapRecord>("get_role_gap", { id }),
    jdBreakdowns: (limit = 50) => call<JdBreakdownRecord[]>("list_jd_breakdowns", { limit }),
    getJdBreakdown: (id: string) => call<JdBreakdownRecord>("get_jd_breakdown", { id }),
  },
  reports: {
    list: (query: ListQuery = {}) => call<ReportSummary[]>("list_reports", { query }),
    get: (id: string) => call<ReportDocument>("get_report", { id }),
    update: (input: {
      id: string;
      title?: string;
      markdown?: string;
      expectedRevision: string;
      adoptExternal: boolean;
    }) => call<ReportDocument>("update_report", { input }),
    remove: (id: string, expectedRevision: string) =>
      call<void>("delete_report", { input: { id, expectedRevision } }),
    restore: (id: string) => call<ReportDocument>("restore_report", { id }),
  },
  history: {
    list: (recordType?: string, limit = 200) =>
      call<HistoryRecord[]>("list_history", { recordType, limit }),
  },
  search: (query: string, kinds?: string[], limit = 50) =>
    call<SearchHit[]>("search_library", { query, kinds, limit }),
  library: {
    status: () => call<LibraryStatus>("library_status"),
    list: () => call<LibraryListView>("list_libraries"),
    create: (input: LibraryPathInput) =>
      call<LibraryMutationResult>("create_library", { input }),
    register: (input: LibraryPathInput) =>
      call<LibraryMutationResult>("register_library", { input }),
    switchTo: (id: string) =>
      call<SwitchLibraryResult>("switch_library", { input: { id } }),
    importLegacy: (sourcePath: string, reportsDir: string, confirm: boolean) =>
      call<ImportOutcome>("import_legacy_library", {
        input: { sourcePath, reportsDir, confirm },
      }),
    previewBackup: (path: string) => call<BackupPreview>("preview_backup", { path }),
    createBackup: (input: CreateBackupInput) =>
      call<BackupSummary>("create_library_backup", { input }),
    restoreBackup: (input: RestoreBackupInput) =>
      call<RestoreOutcome>("restore_library_backup", { input }),
  },
  objects: {
    resolve: (kind: string, entityId: string) =>
      call<ObjectResolution>("resolve_object", { kind, entityId }),
  },
  feedback: {
    submit: (input: SubmitFeedbackInput) =>
      call<FeedbackRecord>("submit_feedback", { input }),
    list: (limit = 20) => call<FeedbackRecord[]>("list_feedback", { limit }),
  },
  mission: {
    today: () => call<Mission | null>("get_today_mission"),
    get: (id: string) => call<Mission>("get_mission", { id }),
    list: (limit = 30) => call<Mission[]>("list_missions", { limit }),
    save: (input: SaveMissionInput) => call<Mission>("save_mission", { input }),
    suggest: (date?: string) =>
      call<Mission>("create_suggested_mission", { date: date ?? null }),
    setStep: (id: string, status: MissionStepStatus) =>
      call<Mission>("set_mission_step_status", { id, status }),
  },
  assets: {
    sprints: () => call<SprintPlan[]>("list_sprint_plans"),
    saveSprint: (input: SaveSprintInput) => call<SprintPlan>("save_sprint_plan", { input }),
    generateSprint: (input: GenerateSprintInput) =>
      call<SprintPlan>("generate_sprint_plan", { input }),
    outcomes: () => call<InterviewOutcome[]>("list_interview_outcomes"),
    saveOutcome: (input: SaveOutcomeInput) => call<InterviewOutcome>("save_interview_outcome", { input }),
    deleteOutcome: (id: string) => call<void>("delete_interview_outcome", { id }),
    debriefs: () => call<FailureDebrief[]>("list_failure_debriefs"),
    saveDebrief: (input: SaveDebriefInput) => call<FailureDebrief>("save_failure_debrief", { input }),
    generateDebrief: (input: GenerateDebriefInput) =>
      call<FailureDebrief>("generate_failure_debrief", { input }),
    activeEvidence: (limit = 50) =>
      call<EvidenceOption[]>("list_active_evidence", { limit }),
    proposeDebriefMemory: (id: string) =>
      call<MemoryItem>("propose_debrief_memory", { input: { id } }),
    roleTasks: () => call<RoleTask[]>("list_role_tasks"),
    getRoleTask: (id: string) => call<RoleTask>("get_role_task", { id }),
    deleteRoleTask: (id: string) => call<void>("delete_role_task", { id }),
    roleTaskResults: (roleTaskId?: string, limit = 50) =>
      call<RoleTaskResult[]>("list_role_task_results", { roleTaskId, limit }),
    startRoleTask: (id: string, locale?: string) =>
      call<TrainingTask>("start_role_task", { id, locale }),
    evaluateRoleTask: (input: EvaluateRoleTaskInput) =>
      call<RoleTaskEvaluationOutcome>("evaluate_role_task", { input }),
    companies: () => call<CompanyProfile[]>("list_company_profiles"),
    saveCompany: (input: SaveCompanyInput) => call<CompanyProfile>("save_company_profile", { input }),
    generateCompany: (input: GenerateCompanyInput) =>
      call<CompanyProfile>("generate_company_profile", { input }),
    stories: () => call<StarStory[]>("list_star_stories"),
    saveStory: (input: SaveStarStoryInput) => call<StarStory>("save_star_story", { input }),
    generateStory: (input: GenerateStarInput) =>
      call<StarStory>("generate_star_story", { input }),
    deleteStory: (id: string) => call<void>("delete_star_story", { id }),
    computeReadiness: () => call<ReadinessSnapshot>("compute_readiness"),
    readinessSnapshots: () => call<ReadinessSnapshot[]>("list_readiness_snapshots"),
    localImports: () => call<LegacyLocalImport[]>("list_legacy_local_imports"),
    activityInsights: (days: InsightRange) => call<ActivityInsights>("get_activity_insights", { days }),
    progressInsights: (days: InsightRange, page: number) =>
      call<ProgressInsights>("get_progress_insights", { days, page }),
    projectLegacy: () => call<Record<string, number>>("project_legacy_assets"),
    importLocal: (input: ImportLegacyLocalInput) =>
      call<LegacyLocalImport>("import_legacy_local", { input }),
  },
  career: {
    goals: () => call<CareerGoal[]>("list_career_goals"),
    saveGoal: (input: SaveCareerGoalInput) => call<CareerGoal>("save_career_goal", { input }),
    archiveGoal: (id: string) => call<void>("archive_career_goal", { id }),
    dailySuggestion: (date?: string) =>
      call<DailyCoachSuggestion>("daily_coach_suggestion", { date: date ?? null }),
  },
  importFile: {
    bytes: (fileName: string, dataBase64: string) =>
      call<ParsedImportFile>("parse_import_bytes", { input: { fileName, dataBase64 } }),
  },
  eventLog: {
    list: (filter: EventLogFilter = {}) =>
      call<EventLogEntry[]>("list_event_log", { filter }),
    export: (path: string, filter: EventLogFilter = {}) =>
      call<EventLogExport>("export_event_log", { path, filter }),
  },
  audit: {
    summary: () => call<AuditSummary>("audit_summary"),
    runs: (filter: AuditFilter = {}) =>
      call<AgentRunSummary[]>("list_agent_runs", { filter }),
    run: (id: string) => call<AgentRunDetail>("get_agent_run", { id }),
    events: (filter: AuditFilter = {}) =>
      call<AuditEventView[]>("list_audit_events", { filter }),
  },
  ai: {
    presets: () => call<ProviderPresetView[]>("list_provider_presets"),
    settings: () => call<AiSettings>("get_ai_settings"),
    saveProvider: (config: ProviderConfig, purposes: ProviderPurpose[] = []) =>
      call<ProviderConfig>("save_provider_config", { config, purposes }),
    setKey: (input: {
      providerId: string;
      baseUrl: string;
      model: string;
      networkScope?: string | null;
      apiKey: string;
    }) => call<boolean>("set_provider_api_key", { input }),
    clearKey: (providerId: string) =>
      call<void>("clear_provider_api_key", { providerId }),
    setMode: (mode: "local_only" | "hybrid") => call<void>("set_ai_mode", { mode }),
    setActive: (providerId: string) => call<void>("set_provider_active", { providerId }),
    test: (providerId: string, requestId: string) => call<string>("test_ai_connection", { providerId, requestId }),
  },
};

/* ----------------------------------------------------- G5–G7 业务类型 */

export interface InterviewRound {
  id: string;
  sessionId: string;
  roundIndex: number;
  question: string;
  answer: string;
  followUpQuestion: string;
  followUpType: string;
  followUpReason: string;
  score: number;
  feedback: string;
  improvementTip: string;
  dimensions: unknown;
  outputStatus: string;
  providerId: string;
  modelId: string;
  promptVersion: string;
  createdAt: string;
  updatedAt: string;
}

export interface InterviewSession {
  id: string;
  caseId: string;
  targetRole: string;
  jdSummary: string;
  mode: string;
  status: string;
  currentRound: number;
  totalRounds: number;
  overallScore?: number | null;
  scoreSource: string;
  rubricKey: string;
  rubricVersion: string;
  evidenceGroupId?: string | null;
  operationId?: string | null;
  providerId: string;
  modelId: string;
  questionPromptVersion: string;
  evaluationPromptVersion: string;
  createdAt: string;
  updatedAt: string;
  rounds: InterviewRound[];
}

export interface TrainingTask {
  id: string;
  title: string;
  taskType: string;
  status: string;
  targetWeakness: string;
  preScore: number;
  postScore: number;
  skillKey: string;
  questionKind: string;
  questionText: string;
  rubricKey: string;
  rubricVersion: string;
  parentTaskId: string;
  caseId?: string | null;
  roleTaskId: string;
  difficulty: string;
  priority: string;
  feedback: string;
  nextAction: string;
  answerText: string;
  tasks: unknown;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillRow {
  skillKey: string;
  score: number;
  level: string;
  evidenceCount: number;
}

export interface MemoryItem {
  id: string;
  layer: string;
  kind: string;
  content: string;
  summary: string;
  sourceKind: string;
  sourceId: string;
  evidenceIds: string[];
  evidenceCount: number;
  confidence: number;
  status: string;
  userConfirmed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WeaknessAssessment {
  id: string;
  skillKey: string;
  evidenceCount: number;
  score?: number | null;
  confidence: number;
  status: string;
  updatedAt: string;
}

export interface CreateInterviewInput {
  providerId: string;
  caseId?: string | null;
  companyProfileId?: string;
  targetRole: string;
  jdSummary: string;
  mode: string;
  totalRounds: number;
}

export interface InterviewComparisonDimension {
  dimension: string;
  from: number | null;
  to: number | null;
  delta: number | null;
}

export interface InterviewComparisonRound {
  roundIndex: number;
  questionFrom: string | null;
  questionTo: string | null;
  scoreFrom: number | null;
  scoreTo: number | null;
  delta: number | null;
  dimensions: InterviewComparisonDimension[];
}

export interface InterviewComparisonSummary {
  id: string;
  targetRole: string;
  mode: string;
  status: string;
  overallScore: number | null;
  roundCount: number;
  totalRounds: number;
  rubricKey: string;
  rubricVersion: string;
  scoreSource: string;
  createdAt: string;
}

export interface InterviewComparison {
  comparable: boolean;
  reasons: string[];
  from: InterviewComparisonSummary;
  to: InterviewComparisonSummary;
  overallDelta: number | null;
  rounds: InterviewComparisonRound[];
  evidence: { from: number; to: number };
}

export interface SubmitAnswerInput {
  sessionId: string;
  roundIndex: number;
  answer: string;
  providerId: string;
  requestId: string;
}

export interface CreateTrainingInput {
  title: string;
  targetWeakness: string;
  skillKey: string;
  questionKind: string;
  questionText: string;
  caseId?: string | null;
  difficulty: string;
  priority: string;
  parentTaskId?: string;
}

export interface GenerateVariantInput {
  parentId: string;
  providerId: string;
  requestId: string;
}

export interface EvaluateTrainingInput {
  taskId: string;
  answer: string;
  providerId: string;
  requestId: string;
}

export interface ProposeMemoryInput {
  layer: string;
  kind: string;
  content: string;
  summary?: string;
  sourceKind: string;
  sourceId?: string;
  evidenceIds: string[];
}

export const extendedIpc = {
  interviews: {
    create: (input: CreateInterviewInput) => call<InterviewSession>("create_interview", { input }),
    submit: (input: SubmitAnswerInput) => call<InterviewSession>("submit_interview_answer", { input }),
    complete: (id: string) => call<InterviewSession>("complete_interview", { id }),
    pause: (id: string) => call<InterviewSession>("pause_interview", { id }),
    resume: (id: string) => call<InterviewSession>("resume_interview", { id }),
    abort: (id: string) => call<InterviewSession>("abort_interview", { id }),
    list: () => call<InterviewSession[]>("list_interviews"),
    get: (id: string) => call<InterviewSession>("get_interview", { id }),
    report: (id: string) => call<ReportDocument>("get_interview_report", { id }),
    compare: (fromId: string, toId: string) =>
      call<InterviewComparison>("compare_interviews", { fromId, toId }),
  },
  training: {
    list: (status?: string) => call<TrainingTask[]>("list_training_tasks", { status }),
    get: (id: string) => call<TrainingTask>("get_training_task", { id }),
    create: (input: CreateTrainingInput, gapResultId?: string) =>
      call<TrainingTask>("create_training_task", { input, gapResultId }),
    start: (id: string) => call<TrainingTask>("start_training_task", { id }),
    evaluate: (input: EvaluateTrainingInput) =>
      call<TrainingTask>("evaluate_training_task", { input }),
    retest: (parentId: string) =>
      call<TrainingTask>("retest_training_task", { parentId }),
    generateVariant: (input: GenerateVariantInput) =>
      call<TrainingTask>("generate_training_variant", { input }),
    skills: () => call<SkillRow[]>("list_skills"),
    report: (id: string) => call<ReportDocument>("get_training_report", { id }),
    generate: (input: { skillKeys: string[]; caseId?: string | null; priority?: string; difficulty?: string }) =>
      call<GenerateTasksOutcome>("generate_training_tasks", { input }),
    snapshots: (limit = 50) => call<GrowthSnapshot[]>("list_growth_snapshots", { limit }),
    createSnapshot: (period?: string) =>
      call<GrowthSnapshot>("create_growth_snapshot", { period: period ?? null }),
    compareSnapshots: (fromId: string, toId: string) =>
      call<Record<string, unknown>>("compare_growth_snapshots", { fromId, toId }),
  },
  memory: {
    list: (status?: string, layer?: string) =>
      call<MemoryItem[]>("list_memories", { status, layer }),
    propose: (input: ProposeMemoryInput) => call<MemoryItem>("propose_memory", { input }),
    confirm: (id: string) => call<MemoryItem>("confirm_memory", { id }),
    correct: (id: string, content: string) =>
      call<MemoryItem>("correct_memory", { id, content }),
    dispute: (id: string) => call<MemoryItem>("dispute_memory", { id }),
    pause: (id: string) => call<MemoryItem>("pause_memory", { id }),
    remove: (id: string) => call<void>("delete_memory", { id }),
    search: (query: string, includeCandidates = true) =>
      call<MemoryItem[]>("search_memories", { query, includeCandidates }),
    assess: (skillKey: string) =>
      call<WeaknessAssessment>("assess_weakness", { skillKey }),
    context: () => call<unknown>("coach_context"),
  },
  agent: {
    tools: () => call<string[]>("agent_tools"),
    startRun: (goal: string) => call<string>("agent_start_run", { goal }),
    callTool: (runId: string, toolName: string, args: Record<string, unknown>) =>
      call<unknown>("agent_call_tool", { runId, toolName, args }),
    coach: (providerId: string, goal: string, requestId?: string) =>
      call<unknown>("coach", { input: { providerId, goal, requestId } }),
  },
};

export { isTauri };
