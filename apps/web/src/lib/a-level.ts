import type { RoleGapReport, WeakPointReport, StarStory, JDBreakdown } from "./types";

const JD_BREAKDOWN_KEY = "mianjingbao_jd_breakdowns";
const ROLE_GAP_KEY = "mianjingbao_role_gap_reports";
const WEAK_POINT_KEY = "mianjingbao_weak_point_reports";
const STAR_STORY_KEY = "mianjingbao_star_stories";

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getJDBreakdowns(): Array<JDBreakdown & { ts: number }> {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(JD_BREAKDOWN_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveJDBreakdown(breakdown: JDBreakdown): void {
  if (!isBrowser()) return;
  try {
    const arr = getJDBreakdowns();
    arr.unshift({ ts: Date.now(), ...breakdown });
    if (arr.length > 20) arr.splice(20);
    localStorage.setItem(JD_BREAKDOWN_KEY, JSON.stringify(arr));
  } catch {}
}

export function getRoleGapReports(): Array<RoleGapReport & { ts: number }> {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(ROLE_GAP_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveRoleGapReport(report: RoleGapReport): void {
  if (!isBrowser()) return;
  try {
    const reports = getRoleGapReports();
    reports.unshift({ ts: Date.now(), ...report });
    if (reports.length > 50) reports.splice(50);
    localStorage.setItem(ROLE_GAP_KEY, JSON.stringify(reports));
  } catch {}
}

export function getWeakPointReports(): Array<WeakPointReport & { ts: number }> {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(WEAK_POINT_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveWeakPointReport(report: WeakPointReport): void {
  if (!isBrowser()) return;
  try {
    const reports = getWeakPointReports();
    reports.unshift({ ts: Date.now(), ...report });
    if (reports.length > 50) reports.splice(50);
    localStorage.setItem(WEAK_POINT_KEY, JSON.stringify(reports));
  } catch {}
}

export function getStarStories(): Array<{ ts: number; stories: StarStory[] }> {
  if (!isBrowser()) return [];
  try {
    const raw = localStorage.getItem(STAR_STORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveStarStories(stories: StarStory[]): void {
  if (!isBrowser()) return;
  try {
    const data = getStarStories();
    data.unshift({ ts: Date.now(), stories });
    if (data.length > 50) data.splice(50);
    localStorage.setItem(STAR_STORY_KEY, JSON.stringify(data));
  } catch {}
}
