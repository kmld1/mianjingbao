import type { TaskProgress, RetentionEvent, GrowthSnapshot, ShareEvent, RecommendationRecord } from "./types";

const TASK_PROGRESS_KEY = "mianjingbao_task_progress";
const RETENTION_KEY = "mianjingbao_retention";
const SHARE_KEY = "mianjingbao_share_events";
const RECOMMENDATION_KEY = "mianjingbao_recommendations";
const GROWTH_KEY = "mianjingbao_growth_snapshots";
const STREAK_KEY = "mianjingbao_streak";
const NUDGE_DISMISSED_KEY = "mianjingbao_nudge_dismissed";

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getTaskProgress(): TaskProgress {
  if (!isBrowser()) {
    return { date: "", tasksCompleted: 0, tasksTotal: 3, streakDays: 0, activeDaysCount: 0, lastActiveAt: "" };
  }
  try {
    const raw = localStorage.getItem(TASK_PROGRESS_KEY);
    if (raw) {
      const p: TaskProgress = JSON.parse(raw);
      const today = new Date().toDateString();
      if (p.date !== today) {
        const yesterday = new Date(Date.now() - 86400000).toDateString();
        const newP: TaskProgress = {
          date: today,
          tasksCompleted: 0,
          tasksTotal: 3,
          streakDays: p.date === yesterday ? p.streakDays : 0,
          activeDaysCount: p.activeDaysCount ?? 0,
          lastActiveAt: p.lastActiveAt,
        };
        localStorage.setItem(TASK_PROGRESS_KEY, JSON.stringify(newP));
        return newP;
      }
      return p;
    }
  } catch {}
  const initial: TaskProgress = {
    date: new Date().toDateString(),
    tasksCompleted: 0,
    tasksTotal: 3,
    streakDays: 0,
    activeDaysCount: 0,
    lastActiveAt: new Date().toISOString(),
  };
  localStorage.setItem(TASK_PROGRESS_KEY, JSON.stringify(initial));
  return initial;
}

export function completeTask(): TaskProgress {
  const p = getTaskProgress();
  p.tasksCompleted = Math.min(p.tasksCompleted + 1, p.tasksTotal);
  p.lastActiveAt = new Date().toISOString();
  if (p.tasksCompleted === p.tasksTotal) {
    p.streakDays += 1;
    addRetentionEvent("streak_milestone", { streak: p.streakDays });
  }
  localStorage.setItem(TASK_PROGRESS_KEY, JSON.stringify(p));
  addRetentionEvent("task_complete", { completed: p.tasksCompleted, total: p.tasksTotal });
  return p;
}

export function getStreakDays(): number {
  if (!isBrowser()) return 0;
  try {
    const raw = localStorage.getItem(STREAK_KEY);
    if (raw) {
      const { days, lastDate } = JSON.parse(raw);
      const today = new Date().toDateString();
      if (lastDate === today) return days;
      const yesterday = new Date(Date.now() - 86400000).toDateString();
      if (lastDate === yesterday) return days;
      return 0;
    }
  } catch {}
  return 0;
}

export function recordDailyCheckin(): void {
  if (!isBrowser()) return;
  const today = new Date().toDateString();
  try {
    const raw = localStorage.getItem(STREAK_KEY);
    if (raw) {
      const { days, lastDate } = JSON.parse(raw);
      if (lastDate === today) return;
      const yesterday = new Date(Date.now() - 86400000).toDateString();
      const newDays = lastDate === yesterday ? days + 1 : 1;
      localStorage.setItem(STREAK_KEY, JSON.stringify({ days: newDays, lastDate: today }));
      addRetentionEvent("daily_checkin", { streak: newDays });
    } else {
      localStorage.setItem(STREAK_KEY, JSON.stringify({ days: 1, lastDate: today }));
      addRetentionEvent("daily_checkin", { streak: 1 });
    }
  } catch {}
}

export function addRetentionEvent(type: RetentionEvent["type"], meta?: Record<string, string | number>): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(RETENTION_KEY);
    const events: RetentionEvent[] = raw ? JSON.parse(raw) : [];
    events.push({ type, ts: Date.now(), meta });
    if (events.length > 500) events.splice(0, events.length - 500);
    localStorage.setItem(RETENTION_KEY, JSON.stringify(events));
  } catch {}
}

export function getRetentionEvents(): RetentionEvent[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(RETENTION_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function recordShare(cardType: string, platform?: string): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(SHARE_KEY);
    const events: ShareEvent[] = raw ? JSON.parse(raw) : [];
    events.push({ id: Date.now().toString(), cardType, sharedAt: new Date().toISOString(), platform });
    if (events.length > 100) events.splice(0, events.length - 100);
    localStorage.setItem(SHARE_KEY, JSON.stringify(events));
  } catch {}
}

export function getShareEvents(): ShareEvent[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(SHARE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function addRecommendation(rec: Omit<RecommendationRecord, "id" | "createdAt" | "acted">): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(RECOMMENDATION_KEY);
    const recs: RecommendationRecord[] = raw ? JSON.parse(raw) : [];
    recs.push({ ...rec, id: Date.now().toString(), createdAt: new Date().toISOString(), acted: false });
    if (recs.length > 50) recs.splice(0, recs.length - 50);
    localStorage.setItem(RECOMMENDATION_KEY, JSON.stringify(recs));
  } catch {}
}

export function getRecommendations(): RecommendationRecord[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(RECOMMENDATION_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function markRecommendationActed(id: string): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(RECOMMENDATION_KEY);
    const recs: RecommendationRecord[] = raw ? JSON.parse(raw) : [];
    const rec = recs.find((r) => r.id === id);
    if (rec) {
      rec.acted = true;
      rec.actedAt = new Date().toISOString();
      localStorage.setItem(RECOMMENDATION_KEY, JSON.stringify(recs));
    }
  } catch {}
}

export function saveGrowthSnapshot(snapshot: Omit<GrowthSnapshot, "date">): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(GROWTH_KEY);
    const snapshots: GrowthSnapshot[] = raw ? JSON.parse(raw) : [];
    const today = new Date().toDateString();
    const existing = snapshots.findIndex((s) => s.date === today);
    const entry: GrowthSnapshot = { ...snapshot, date: today };
    if (existing >= 0) snapshots[existing] = entry;
    else snapshots.push(entry);
    if (snapshots.length > 90) snapshots.splice(0, snapshots.length - 90);
    localStorage.setItem(GROWTH_KEY, JSON.stringify(snapshots));
  } catch {}
}

export function getGrowthSnapshots(): GrowthSnapshot[] {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(GROWTH_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function shouldShowNudge(): boolean {
  if (!isBrowser()) return false;
  try {
    const raw = localStorage.getItem(NUDGE_DISMISSED_KEY);
    if (raw) {
      const { date } = JSON.parse(raw);
      return date !== new Date().toDateString();
    }
  } catch {}
  return true;
}

export function dismissNudge(): void {
  if (!isBrowser()) return;
  localStorage.setItem(NUDGE_DISMISSED_KEY, JSON.stringify({ date: new Date().toDateString() }));
  addRetentionEvent("nudge_dismissed");
}

export function getTodayTasks(): { id: string; title: string; desc: string; href: string; done: boolean }[] {
  const progress = getTaskProgress();
  return [
    { id: "task_review", title: "复盘一次面试", desc: "粘贴面试记录，看清短板", href: "/analysis", done: progress.tasksCompleted >= 1 },
    { id: "task_drill", title: "完成一项训练", desc: "针对性提升薄弱维度", href: "/training", done: progress.tasksCompleted >= 2 },
    { id: "task_mock", title: "模拟面试练习", desc: "全真模拟，提升实战能力", href: "/questions", done: progress.tasksCompleted >= 3 },
  ];
}
