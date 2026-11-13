import type { ApiResponse } from "./api-contract";

export interface ScoreResult {
  attemptId?: string;
  attemptKind?: "initial" | "revision" | "transfer";
  rescored?: boolean;
  reportId?: string | null;
  score: number;
  rubricBreakdown: Record<string, number>;
  feedback: string;
  evidence: string;
  nextAction: string;
  coachFeedback?: {
    problems: string;
    why: string;
    howToFix: string;
    structure: string;
    next: string;
  } | null;
}

const QUESTION_TEMPLATES: Record<string, string> = {
  technical_explain: "questionTemplate.technical_explain",
  project_deep_dive: "questionTemplate.project_deep_dive",
  star_rewrite: "questionTemplate.star_rewrite",
  motivation_answer: "questionTemplate.motivation_answer",
  pressure_mock: "questionTemplate.pressure_mock",
  risk_fix: "questionTemplate.risk_fix",
  next_round_preparation: "questionTemplate.next_round_preparation",
};

export function getTrainingScoreQuestion(taskType: string | undefined, fallback: string, translate: (key: string) => string) {
  const key = taskType ? QUESTION_TEMPLATES[taskType] : undefined;
  const question = typeof key === "string" ? translate(key) : "";
  return question ? { question, questionId: `task-template:${taskType}` } : { question: fallback };
}

interface TrainingScoreInput {
  taskId: string;
  question: string;
  questionId?: string;
  userAnswer: string;
  rescore: boolean;
}

export interface TrainingScoreRetry {
  body: string;
  key: string;
}

export async function submitTrainingScore(retry: { current: TrainingScoreRetry | null }, input: TrainingScoreInput) {
  const body = JSON.stringify({
    taskId: input.taskId,
    question: input.question.trim(),
    questionId: input.questionId,
    userAnswer: input.userAnswer.trim(),
    rescore: input.rescore,
  });
  const request = retry.current?.body === body ? retry.current : {
    body,
    key: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
  retry.current = request;

  const response = await fetch("/api/training-tasks/ai-score", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-idempotency-key": request.key },
    credentials: "include",
    body: request.body,
  });
  const json = await response.json().catch(() => null) as (ApiResponse<ScoreResult> & { message?: string }) | null;
  const data = json?.data;
  const result = response.ok && json?.success && typeof data?.score === "number" ? {
    ...data,
    rubricBreakdown: data.rubricBreakdown ?? {},
    feedback: data.feedback ?? "",
    evidence: data.evidence ?? "",
    nextAction: data.nextAction ?? "",
  } : null;
  const rejected = json?.error === "training_score_request_conflict" || json?.error === "training_observation_deleted" || json?.errorCode === "model_error" ||
    (response.ok ? json?.success === false : response.status < 500 && response.status !== 408 && response.status !== 409);
  if ((result || rejected) && retry.current === request) retry.current = null;

  return { result, error: json?.message || json?.error };
}

export interface AnswerState {
  /** 当前编辑器中的回答（任何错误路径都不得清空） */
  answer: string;
  loading: boolean;
  error: string;
  result: ScoreResult | null;
}

export const INITIAL_ANSWER_STATE: AnswerState = {
  answer: "",
  loading: false,
  error: "",
  result: null,
};

export type AnswerAction =
  | { type: "SET_ANSWER"; answer: string }
  | { type: "SCORE_START" }
  | { type: "SCORE_SUCCESS"; result: ScoreResult }
  | { type: "SCORE_ERROR"; error: string }
  | { type: "RESET" };

/**
 * 回答工作台 reducer：SCORE_ERROR（AI timeout / invalid output / 网络错误）
 * 与重新评分均保留当前 answer —— Release Gate 契约。
 */
export function answerStateReducer(state: AnswerState, action: AnswerAction): AnswerState {
  switch (action.type) {
    case "SET_ANSWER":
      return { ...state, answer: action.answer };
    case "SCORE_START":
      return { ...state, loading: true, error: "" };
    case "SCORE_SUCCESS":
      return { ...state, loading: false, result: action.result };
    case "SCORE_ERROR":
      // answer 与已有 result 原样保留，仅记录错误
      return { ...state, loading: false, error: action.error };
    case "RESET":
      return INITIAL_ANSWER_STATE;
  }
}
