import { describe, expect, test } from "vitest";
import { deadlineRemainingLabel, toDeadlineState, toHeroReadinessVM, toReadinessVM, toTrendState } from "./dashboard-view-model";

describe("dashboard view model rules", () => {
  test("insufficient evidence shows 待评估, never a fabricated 50", () => {
    expect(toReadinessVM({})).toEqual({ state: "notEvaluated", score: null, levelLabel: null });
    expect(toReadinessVM({ score: undefined, evaluated: false })).toEqual({ state: "notEvaluated", score: null, levelLabel: null });
  });

  test("real scores are clamped and mapped to levels", () => {
    expect(toReadinessVM({ score: 72, evaluated: true })).toEqual({ state: "evaluated", score: 72, levelLabel: "ready" });
    expect(toReadinessVM({ score: 120, evaluated: true }).score).toBe(100);
    expect(toReadinessVM({ score: 88, evaluated: true }).levelLabel).toBe("strong");
    expect(toReadinessVM({ score: 40, evaluated: true }).levelLabel).toBe("weak");
  });

  test("deadline states: future / expired / none", () => {
    const future = new Date(Date.now() + 86_400_000 * 5).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    expect(toDeadlineState(future)).toBe("future");
    expect(toDeadlineState(past)).toBe("expired");
    expect(toDeadlineState(null)).toBe("none");
    expect(deadlineRemainingLabel(past)).toBe("目标日期已到期");
  });

  test("hero readiness: no real evidence → 待评估, never a fabricated 50", () => {
    // 无任何分析/训练时 readinessScore 为 0：hero 不得显示服务端规则默认 50
    expect(toHeroReadinessVM({})).toEqual({ state: "notEvaluated", score: null, level: null });
    expect(toHeroReadinessVM({ readinessScore: 0 })).toEqual({ state: "notEvaluated", score: null, level: null });
    // 即使 offerReadiness 快照存在（服务端兜底 50），readinessScore=0 仍判定待评估
    expect(toHeroReadinessVM({ readinessScore: 0, offerReadiness: { totalScore: 50, level: "developing" } }))
      .toEqual({ state: "notEvaluated", score: null, level: null });
  });

  test("hero readiness: real score shows as-is with level", () => {
    expect(toHeroReadinessVM({ readinessScore: 68, offerReadiness: { totalScore: 68, level: "ready" } }))
      .toEqual({ state: "evaluated", score: 68, level: "ready" });
    expect(toHeroReadinessVM({ readinessScore: 120 }).score).toBe(100);
  });

  test("trend requires at least 2 points", () => {
    expect(toTrendState(0)).toBe("insufficientData");
    expect(toTrendState(1)).toBe("insufficientData");
    expect(toTrendState(2)).toBe("enoughData");
  });
});
