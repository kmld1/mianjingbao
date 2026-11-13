import type { StoredAnalysis, ScoreDimensions, PersonalityType } from "./types";

export interface UserProfile {
  personalityType: PersonalityType | null;
  personalityStability: number;
  avgScore: number;
  highestScore: number;
  scoreTrend: number;
  totalAnalyses: number;
  weakDimensions: string[];
  strongDimensions: string[];
  topLossReasons: string[];
  bestFitRoles: string[];
  currentPhase: "beginner" | "improving" | "advanced" | "expert";
  recentProgress: number;
  recommendedNextStep: string;
  trainingCompletionRate: number;
  lastAnalysisDate: string | null;
}

export interface AnalysisComparison {
  scoreDiff: number;
  dimensionDiffs: Partial<Record<keyof ScoreDimensions, number>>;
  newStrengths: string[];
  improvedWeaknesses: string[];
  newWeaknesses: string[];
  personalityChanged: boolean;
  overallProgress: "improved" | "stable" | "declined";
}

const DIMENSION_KEYS: (keyof ScoreDimensions)[] = ["logic", "expression", "professionalism", "structure", "depth"];

export function computeUserProfile(analyses: StoredAnalysis[]): UserProfile {
  if (analyses.length === 0) {
    return {
      personalityType: null,
      personalityStability: 0,
      avgScore: 0,
      highestScore: 0,
      scoreTrend: 0,
      totalAnalyses: 0,
      weakDimensions: [],
      strongDimensions: [],
      topLossReasons: [],
      bestFitRoles: [],
      currentPhase: "beginner",
      recentProgress: 0,
      recommendedNextStep: "start_first_analysis",
      trainingCompletionRate: 0,
      lastAnalysisDate: null,
    };
  }

  const scores = analyses.map((a) => a.overallScore);
  const avgScore = Math.round(scores.reduce((s, v) => s + v, 0) / scores.length);
  const highestScore = Math.max(...scores);
  const scoreTrend = analyses.length >= 2 ? scores[0] - scores[scores.length - 1] : 0;

  const personalityType = computeDominantPersonality(analyses);
  const personalityStability = computePersonalityStability(analyses);

  const avgDims = computeAvgDimensions(analyses);
  const weakDimensions = DIMENSION_KEYS.filter((k) => avgDims[k] < 60).sort((a, b) => avgDims[a] - avgDims[b]);
  const strongDimensions = DIMENSION_KEYS.filter((k) => avgDims[k] >= 70).sort((a, b) => avgDims[b] - avgDims[a]);

  const topLossReasons = extractTopLossReasons(analyses);
  const bestFitRoles = computeBestFitRoles(avgDims);

  const currentPhase = computePhase(avgScore, analyses.length);
  const recentProgress = analyses.length >= 2 ? scores[0] - scores[1] : 0;
  const recommendedNextStep = computeNextStep(weakDimensions, currentPhase, analyses.length);
  const trainingCompletionRate = computeTrainingRate(analyses);
  const lastAnalysisDate = analyses[0]?.createdAt || null;

  return {
    personalityType,
    personalityStability,
    avgScore,
    highestScore,
    scoreTrend,
    totalAnalyses: analyses.length,
    weakDimensions,
    strongDimensions,
    topLossReasons,
    bestFitRoles,
    currentPhase,
    recentProgress,
    recommendedNextStep,
    trainingCompletionRate,
    lastAnalysisDate,
  };
}

export function compareAnalyses(current: StoredAnalysis, previous: StoredAnalysis): AnalysisComparison {
  const scoreDiff = current.overallScore - previous.overallScore;

  const dimensionDiffs: Partial<Record<keyof ScoreDimensions, number>> = {};
  if (current.dimensions && previous.dimensions) {
    for (const k of DIMENSION_KEYS) {
      dimensionDiffs[k] = current.dimensions[k] - previous.dimensions[k];
    }
  }

  const prevWeakSet = new Set(previous.weaknesses);
  const currWeakSet = new Set(current.weaknesses);
  const prevStrongSet = new Set(previous.strengths);

  const newStrengths = current.strengths.filter((s) => !prevStrongSet.has(s));
  const improvedWeaknesses = previous.weaknesses.filter((w) => !currWeakSet.has(w));
  const newWeaknesses = current.weaknesses.filter((w) => !prevWeakSet.has(w));
  const personalityChanged = (current.nextBestAction || "") !== (previous.nextBestAction || "");

  const overallProgress: AnalysisComparison["overallProgress"] =
    scoreDiff > 3 ? "improved" : scoreDiff < -3 ? "declined" : "stable";

  return {
    scoreDiff,
    dimensionDiffs,
    newStrengths,
    improvedWeaknesses,
    newWeaknesses,
    personalityChanged,
    overallProgress,
  };
}

function computeDominantPersonality(analyses: StoredAnalysis[]): PersonalityType | null {
  if (analyses.length === 0) return null;

  const avgDims = computeAvgDimensions(analyses);
  const avgScore = analyses.reduce((s, a) => s + a.overallScore, 0) / analyses.length;

  const allHigh = DIMENSION_KEYS.every(k => avgDims[k] >= 75);
  if (allHigh) return "allRounder";
  if (avgScore < 60) return "potential";

  const allEqual = DIMENSION_KEYS.every(k => Math.abs(avgDims[k] - avgDims[DIMENSION_KEYS[0]]) <= 10);
  if (allEqual) return "balanced";

  const maxDim = DIMENSION_KEYS.reduce((max, k) => avgDims[k] > avgDims[max] ? k : max, DIMENSION_KEYS[0]);
  const dimToPersonality: Record<string, PersonalityType> = {
    logic: "logical",
    expression: "expressive",
    professionalism: "professional",
    structure: "architect",
    depth: "deepThinker",
  };
  return dimToPersonality[maxDim] || "logical";
}

function computePersonalityStability(analyses: StoredAnalysis[]): number {
  if (analyses.length < 2) return 0;
  const types = analyses.slice(0, 5).map((a) => {
    const p = computeDominantPersonality([a]);
    return p || "logical";
  });
  const first = types[0];
  const sameCount = types.filter((t) => t === first).length;
  return Math.round((sameCount / types.length) * 100);
}

function computeAvgDimensions(analyses: StoredAnalysis[]): ScoreDimensions {
  const withDims = analyses.filter((a) => a.dimensions);
  if (withDims.length === 0) {
    return { logic: 50, expression: 50, professionalism: 50, structure: 50, depth: 50 };
  }
  const sum: ScoreDimensions = { logic: 0, expression: 0, professionalism: 0, structure: 0, depth: 0 };
  for (const a of withDims) {
    for (const k of DIMENSION_KEYS) {
      sum[k] += a.dimensions![k];
    }
  }
  const n = withDims.length;
  return {
    logic: Math.round(sum.logic / n),
    expression: Math.round(sum.expression / n),
    professionalism: Math.round(sum.professionalism / n),
    structure: Math.round(sum.structure / n),
    depth: Math.round(sum.depth / n),
  };
}

function extractTopLossReasons(analyses: StoredAnalysis[]): string[] {
  const allReasons: string[] = [];
  for (const a of analyses.slice(0, 10)) {
    allReasons.push(...a.weaknesses);
  }
  const freq: Record<string, number> = {};
  for (const r of allReasons) {
    freq[r] = (freq[r] || 0) + 1;
  }
  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([r]) => r);
}

function computeBestFitRoles(avgDims: ScoreDimensions): string[] {
  const roles: { name: string; score: number }[] = [
    { name: "tech", score: avgDims.logic * 0.35 + avgDims.depth * 0.35 + avgDims.professionalism * 0.15 + avgDims.structure * 0.15 },
    { name: "product", score: avgDims.logic * 0.25 + avgDims.expression * 0.25 + avgDims.structure * 0.25 + avgDims.depth * 0.25 },
    { name: "marketing", score: avgDims.expression * 0.45 + avgDims.structure * 0.25 + avgDims.professionalism * 0.15 + avgDims.depth * 0.15 },
    { name: "operation", score: avgDims.structure * 0.35 + avgDims.expression * 0.25 + avgDims.professionalism * 0.25 + avgDims.logic * 0.15 },
    { name: "finance", score: avgDims.professionalism * 0.35 + avgDims.logic * 0.3 + avgDims.depth * 0.2 + avgDims.structure * 0.15 },
    { name: "hr", score: avgDims.expression * 0.4 + avgDims.professionalism * 0.25 + avgDims.structure * 0.2 + avgDims.logic * 0.15 },
    { name: "design", score: avgDims.expression * 0.35 + avgDims.depth * 0.25 + avgDims.logic * 0.2 + avgDims.structure * 0.2 },
    { name: "general", score: (avgDims.logic + avgDims.expression + avgDims.professionalism + avgDims.structure + avgDims.depth) / 5 },
  ];
  return roles.sort((a, b) => b.score - a.score).slice(0, 3).map((r) => r.name);
}

function computePhase(avgScore: number, count: number): UserProfile["currentPhase"] {
  if (count <= 1) return "beginner";
  if (avgScore >= 80) return "expert";
  if (avgScore >= 65) return "advanced";
  return "improving";
}

function computeNextStep(weakDims: string[], phase: string, count: number): string {
  if (count === 0) return "start_first_analysis";
  if (phase === "beginner") return "complete_more_analyses";
  if (weakDims.length === 0) return "try_mock_interview";
  return `improve_${weakDims[0]}`;
}

function computeTrainingRate(analyses: StoredAnalysis[]): number {
  const withDrill = analyses.filter((a) => a.drillPlan && a.drillPlan.length > 0);
  if (analyses.length === 0) return 0;
  return Math.round((withDrill.length / analyses.length) * 100);
}
