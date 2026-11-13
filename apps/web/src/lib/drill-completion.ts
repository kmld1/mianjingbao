import type { DrillResult, DrillTask } from "@/lib/types";

export type DrillTaskWithCompletion = DrillTask & { completed: boolean };

/** Completion is keyed by the drill's position in the analysis plan, never by type. */
export function applyDrillCompletion(tasks: DrillTask[], results: DrillResult[]): DrillTaskWithCompletion[] {
  const completedIndexes = new Set(
    results
      .map((result) => result.drillIndex)
      .filter((index): index is number => Number.isSafeInteger(index) && index! >= 0),
  );
  return tasks.map((task, index) => ({ ...task, completed: completedIndexes.has(index) }));
}