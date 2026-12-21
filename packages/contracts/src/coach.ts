/** Wire types for the local, revision-checked projection of a preparation case. */
export type PracticeMethod = "outline" | "example";
export type ProviderPurpose = "analysis" | "interview" | "training" | "assets" | "coach" | "history";
export interface CoachPreferences {
  interviewDate: string;
  minutes: number;
  language: "" | "zh-CN" | "en";
  length: "" | "concise" | "detailed";
  intensity: "" | "gentle" | "normal" | "intense";
  style: "" | PracticeMethod;
  waitForAnswer: boolean;
}
export interface CoachObservation {
  id: string;
  taskId: string;
  source: "interview" | "training";
  question: string;
  answer: string;
  corrected: boolean;
  createdAt: string;
  skill: string;
  score: number;
}
export interface CoachPlan {
  focus: "" | "ownership" | "tradeoff";
  state: "unverified" | "recurring" | "recheck" | "single" | "spaced" | "mixed";
  sources: string[];
  intervalDays: number;
  dueAt: string;
  difficulty: "easy" | "medium" | "hard";
  nextQuestion: string;
}
export interface CoachMethod {
  id: PracticeMethod;
  version: number;
  enabled: boolean;
  state: "disabled" | "supported" | "unverified" | "demoted";
  results: {taskId: string; delta: number; feedback: number; delayed: boolean; skill: string; difficulty: string}[];
}
export type PracticeSource = "evidence" | "report" | "outcome" | "debrief";
export interface ReportSource {
  caseId: string; role: string; id: string | null; question: string; answer: string; feedback: string;
}
export interface CoachPractice {
  originalQuestion: string;
  originalAnswer: string;
  comparable: boolean;
  id: string;
  parentId: string;
  kind: "rewrite" | "transfer";
  method: PracticeMethod;
  version: number;
  question: string;
  answer: string;
  quote: string;
  goal: string;
  feedback: number;
  score: number;
  previous: number;
  dueAt: string;
  completedAt: string | null;
  sourceKind: PracticeSource;
  sourceId: string;
  evidenceId: string | null;
}
export interface CoachView {
  libraryId: string;
  revision: number;
  active: boolean;
  enabled: boolean;
  caseId: string;
  role: string;
  resumeId: string;
  resumeVersion: string;
  preferences: CoachPreferences;
  facts: {id: string; content: string; evidenceIds: string[]}[];
  evidence: CoachObservation[];
  plan: CoachPlan;
  methods: CoachMethod[];
  pending: CoachPractice | null;
  recent: CoachPractice[];
  scheduled: CoachPractice[];
  memoryIds: string[];
}
export type CoachAction =
  | {type: "enable"; enabled: boolean}
  | {type: "select" | "forget"}
  | {type: "save"; preferences: CoachPreferences}
  | {type: "cite"; quote: string; statement: string; resumeVersion: string}
  | {type: "method"; method: PracticeMethod; version: number; enabled: boolean}
  | {type: "feedback"; taskId: string; value: number}
  | {type: "practice"; source: PracticeSource; sourceId: string; evidenceId?: string; quote: string; goal: string; method: PracticeMethod; delayed: boolean}
  | {type: "transfer"; parentId: string; method: PracticeMethod; delayed: boolean}
  | {type: "confirm"; ids: string[]}
  | {type: "review"; ids: string[]; decision:"confirm" | "correct" | "resume" | "pause" | "reject" | "delete"; content?:string; unassigned?:boolean};
