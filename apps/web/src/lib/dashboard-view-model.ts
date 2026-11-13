/** Dashboard 展示规则：把 API 数据转为 UI 友好状态；不足证据不造假。 */

export type ReadinessState = "evaluated" | "notEvaluated";
export type DeadlineState = "future" | "expired" | "none";
export type TrendState = "enoughData" | "insufficientData";

export interface ReadinessVM {
  state: ReadinessState;
  score: number | null;
  levelLabel: string | null;
}

export function toReadinessVM(input: {
  score?: number | null;
  evaluated?: boolean;
}): ReadinessVM {
  if (!input.evaluated || input.score === null || input.score === undefined) {
    return { state: "notEvaluated", score: null, levelLabel: null };
  }
  const score = Math.min(100, Math.max(0, Math.round(input.score)));
  const levelLabel = score >= 80 ? "strong" : score >= 65 ? "ready" : score >= 50 ? "developing" : "weak";
  return { state: "evaluated", score, levelLabel };
}

export interface HeroReadinessVM {
  state: "evaluated" | "notEvaluated";
  score: number | null;
  level: string | null;
}

/**
 * Command Center Hero 展示规则：readinessScore 来自训练/分析真实聚合，
 * 为 0 表示无任何 evidence（未做过分析/训练）——显示待评估，禁止回退
 * 到服务端规则的默认 50。
 */
export function toHeroReadinessVM(input: {
  readinessScore?: number;
  offerReadiness?: { totalScore: number; level: string } | null;
}): HeroReadinessVM {
  const readinessScore = typeof input.readinessScore === "number" ? input.readinessScore : 0;
  if (readinessScore <= 0) {
    return { state: "notEvaluated", score: null, level: null };
  }
  return {
    state: "evaluated",
    score: Math.min(100, Math.max(0, Math.round(readinessScore))),
    level: input.offerReadiness?.level ?? null,
  };
}

export function toDeadlineState(deadline?: string | null): DeadlineState {
  if (!deadline) return "none";
  const time = new Date(deadline).getTime();
  if (Number.isNaN(time)) return "none";
  return time > Date.now() ? "future" : "expired";
}

export function toTrendState(pointCount: number): TrendState {
  return pointCount >= 2 ? "enoughData" : "insufficientData";
}

export function deadlineRemainingLabel(deadline: string, now = Date.now()): string {
  const days = Math.ceil((new Date(deadline).getTime() - now) / 86_400_000);
  if (days <= 0) return "目标日期已到期";
  return `剩余 ${days} 天`;
}
