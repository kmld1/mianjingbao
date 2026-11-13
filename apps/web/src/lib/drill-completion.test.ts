import { describe, expect, test } from "vitest";
import { applyDrillCompletion } from "./drill-completion";
import type { DrillResult, DrillTask } from "./types";

const tasks: DrillTask[] = [
  { type: "star", title: "第一题", targetWeakness: "", prompt: "", evaluationCriteria: "" },
  { type: "star", title: "第二题", targetWeakness: "", prompt: "", evaluationCriteria: "" },
];

function result(drillIndex: number | undefined, drillType: DrillResult["drillType"] = "star"): DrillResult {
  return {
    id: `r-${drillIndex}`,
    analysisId: "analysis-1",
    drillIndex,
    drillType,
    createdAt: "2026-11-13T00:00:00.000Z",
    userAnswer: "answer",
    score: 80,
    feedback: "feedback",
  };
}

describe("history drill completion", () => {
  test("shows 1/1 when the library has a result for question index 0", () => {
    const completed = applyDrillCompletion(tasks.slice(0, 1), [result(0)]);
    expect(completed.filter((task) => task.completed)).toHaveLength(1);
  });

  test("does not mark another question of the same type as complete", () => {
    const completed = applyDrillCompletion(tasks, [result(0)]);
    expect(completed.map((task) => task.completed)).toEqual([true, false]);
  });

  test("ignores results without a question index", () => {
    const completed = applyDrillCompletion(tasks, [result(undefined)]);
    expect(completed.every((task) => !task.completed)).toBe(true);
  });
});