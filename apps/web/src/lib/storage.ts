import type { StoredAnalysis, UsageStats, ActionPlan, DrillResult } from "./types";
import { getDesktopBridge } from "./desktop-bridge";
const getMembershipTier = () => "free";

const STORAGE_KEY = "mianjingbao_analyses";
const USAGE_KEY = "mianjingbao_usage";
const ACTION_PLAN_KEY = "mianjingbao_action_plan";
const ACHIEVEMENTS_KEY = "mianjingbao_achievements";
const DRILL_RESULTS_KEY = "mianjingbao_drill_results";
const FREE_LIMIT = 3;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getAnalyses(): StoredAnalysis[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveAnalysis(analysis: StoredAnalysis): void {
  if (!isBrowser()) return;
  try {
    // Desktop drafts live in SQLite; avoid mirroring the full resume into the renderer cache.
    const entry = getDesktopBridge() ? { ...analysis, transcript: "" } : analysis;
    const list = getAnalyses();
    list.unshift(entry);
    if (list.length > 100) list.length = 100;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    checkAndUnlockAchievements(list);
  } catch {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
  }
}

export function deleteAnalysis(id: string): void {
  if (!isBrowser()) return;
  const list = getAnalyses().filter((a) => a.id !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function getUsageStats(): UsageStats {
  if (!isBrowser()) return { freeUsed: 0, freeLimit: FREE_LIMIT, periodStart: new Date().toISOString() };
  try {
    const raw = localStorage.getItem(USAGE_KEY);
    if (raw) {
      const stats: UsageStats = JSON.parse(raw);
      const periodDate = new Date(stats.periodStart);
      const now = new Date();
      if (periodDate.getMonth() !== now.getMonth() || periodDate.getFullYear() !== now.getFullYear()) {
        const reset: UsageStats = { freeUsed: 0, freeLimit: FREE_LIMIT, periodStart: now.toISOString() };
        localStorage.setItem(USAGE_KEY, JSON.stringify(reset));
        return reset;
      }
      if (getMembershipTier() !== "free") {
        stats.freeLimit = 999;
      }
      return stats;
    }
  } catch {}
  const stats: UsageStats = { freeUsed: 0, freeLimit: FREE_LIMIT, periodStart: new Date().toISOString() };
  localStorage.setItem(USAGE_KEY, JSON.stringify(stats));
  return stats;
}

export function incrementUsage(): UsageStats {
  const stats = getUsageStats();
  stats.freeUsed += 1;
  if (isBrowser()) localStorage.setItem(USAGE_KEY, JSON.stringify(stats));
  return stats;
}

export function canUseFree(): boolean {
  if (getMembershipTier() !== "free") return true;
  const stats = getUsageStats();
  return stats.freeUsed < stats.freeLimit;
}

export function getActionPlan(): ActionPlan | null {
  if (!isBrowser()) return null;
  try {
    const raw = localStorage.getItem(ACTION_PLAN_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveActionPlan(plan: ActionPlan): void {
  if (!isBrowser()) return;
  try {
    localStorage.setItem(ACTION_PLAN_KEY, JSON.stringify(plan));
  } catch {
    try { localStorage.removeItem(ACTION_PLAN_KEY); } catch {}
  }
}

export interface Achievement {
  id: string;
  title: string;
  description: string;
  unlockedAt?: string;
  icon: string;
}

const ALL_ACHIEVEMENTS: Achievement[] = [
  { id: "first_review", title: "first_review", description: "first_review_desc", icon: "🎯" },
  { id: "five_reviews", title: "five_reviews", description: "five_reviews_desc", icon: "📚" },
  { id: "ten_reviews", title: "ten_reviews", description: "ten_reviews_desc", icon: "🏆" },
  { id: "score_80", title: "score_80", description: "score_80_desc", icon: "⭐" },
  { id: "score_90", title: "score_90", description: "score_90_desc", icon: "💎" },
  { id: "improvement", title: "improvement", description: "improvement_desc", icon: "📈" },
  { id: "mock_first", title: "mock_first", description: "mock_first_desc", icon: "🎤" },
  { id: "all_dimensions_70", title: "all_dimensions_70", description: "all_dimensions_70_desc", icon: "🌟" },
];

export function getAchievements(): Achievement[] {
  if (!isBrowser()) return ALL_ACHIEVEMENTS;
  try {
    const raw = localStorage.getItem(ACHIEVEMENTS_KEY);
    const unlocked: Record<string, string> = raw ? JSON.parse(raw) : {};
    return ALL_ACHIEVEMENTS.map((a) => ({
      ...a,
      unlockedAt: unlocked[a.id],
    }));
  } catch {
    return ALL_ACHIEVEMENTS;
  }
}

function unlockAchievement(id: string): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(ACHIEVEMENTS_KEY);
    const unlocked: Record<string, string> = raw ? JSON.parse(raw) : {};
    if (!unlocked[id]) {
      unlocked[id] = new Date().toISOString();
      localStorage.setItem(ACHIEVEMENTS_KEY, JSON.stringify(unlocked));
    }
  } catch {}
}

function checkAndUnlockAchievements(analyses: StoredAnalysis[]): void {
  if (analyses.length >= 1) unlockAchievement("first_review");
  if (analyses.length >= 5) unlockAchievement("five_reviews");
  if (analyses.length >= 10) unlockAchievement("ten_reviews");

  const latest = analyses[0];
  if (latest?.overallScore >= 80) unlockAchievement("score_80");
  if (latest?.overallScore >= 90) unlockAchievement("score_90");

  if (analyses.length >= 2) {
    const current = analyses[0].overallScore;
    const previous = analyses[1].overallScore;
    if (current > previous) unlockAchievement("improvement");
  }

  if (latest?.dimensions) {
    const d = latest.dimensions;
    if (d.logic >= 70 && d.expression >= 70 && d.professionalism >= 70 && d.structure >= 70 && d.depth >= 70) {
      unlockAchievement("all_dimensions_70");
    }
  }
}

export function unlockMockAchievement(): void {
  unlockAchievement("mock_first");
}

export function getDrillResults(): DrillResult[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(DRILL_RESULTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveDrillResult(result: DrillResult): void {
  if (!isBrowser()) return;
  try {
    // Desktop drafts live in SQLite; keep the local result summary without the answer text.
    const entry = getDesktopBridge() ? { ...result, userAnswer: "" } : result;
    const list = getDrillResults();
    list.unshift(entry);
    if (list.length > 200) list.length = 200;
    localStorage.setItem(DRILL_RESULTS_KEY, JSON.stringify(list));
  } catch {
    try { localStorage.removeItem(DRILL_RESULTS_KEY); } catch {}
  }
}

export function hasDrillResultsCache(): boolean {
  if (!isBrowser()) return false;
  try {
    const raw = localStorage.getItem(DRILL_RESULTS_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.length > 0 : true;
  } catch {
    // An unreadable cache must not be discarded by a library switch.
    return true;
  }
}

export function removeDrillResults(ids: string[]): void {
  if (!isBrowser() || ids.length === 0) return;
  try {
    const removed = new Set(ids);
    const list = getDrillResults().filter((result) => !removed.has(result.id));
    localStorage.setItem(DRILL_RESULTS_KEY, JSON.stringify(list));
  } catch {}
}

export function getLatestDrillResult(analysisId: string): DrillResult | null {
  const results = getDrillResults();
  const filtered = results.filter((r) => r.analysisId === analysisId);
  return filtered.length > 0 ? filtered[0] : null;
}

export function getDrillResultsForAnalysis(analysisId: string): DrillResult[] {
  return getDrillResults().filter((r) => r.analysisId === analysisId);
}
