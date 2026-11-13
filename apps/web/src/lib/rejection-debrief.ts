import type { RejectionReport } from "./types";

const REJECTION_KEY = "mianjingbao_rejections";
const MEMORY_KEY = "mianjingbao_memory";
const PERSONA_HISTORY_KEY = "mianjingbao_persona_history";

export function getRejectionReports(): RejectionReport[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(REJECTION_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function saveRejectionReport(report: Omit<RejectionReport, "id" | "createdAt">): RejectionReport {
  const entry: RejectionReport = {
    ...report,
    id: `rej_${Date.now()}`,
    createdAt: new Date().toISOString(),
  };
  try {
    const raw = localStorage.getItem(REJECTION_KEY);
    const reports: RejectionReport[] = raw ? JSON.parse(raw) : [];
    reports.unshift(entry);
    if (reports.length > 50) reports.splice(50);
    localStorage.setItem(REJECTION_KEY, JSON.stringify(reports));
  } catch {}
  return entry;
}

export function deleteRejectionReport(id: string): void {
  try {
    const raw = localStorage.getItem(REJECTION_KEY);
    const reports: RejectionReport[] = raw ? JSON.parse(raw) : [];
    const filtered = reports.filter((r) => r.id !== id);
    localStorage.setItem(REJECTION_KEY, JSON.stringify(filtered));
  } catch {}
}

export function saveMemorySnapshot(snapshot: {
  totalAnalyses: number;
  avgScore: number;
  weakDimensions: string[];
  strongDimensions: string[];
  personalityType: string | null;
  topLossReasons: string[];
  lastTrainingAt: string | null;
}): void {
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    const snapshots = raw ? JSON.parse(raw) : [];
    snapshots.push({ ts: Date.now(), ...snapshot });
    if (snapshots.length > 100) snapshots.splice(0, snapshots.length - 100);
    localStorage.setItem(MEMORY_KEY, JSON.stringify(snapshots));
  } catch {}
}

export function getMemorySnapshots(): Array<{
  ts: number;
  totalAnalyses: number;
  avgScore: number;
  weakDimensions: string[];
  strongDimensions: string[];
  personalityType: string | null;
  topLossReasons: string[];
  lastTrainingAt: string | null;
}> {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function savePersonaHistory(entry: {
  type: string;
  score: number;
  trigger: string;
}): void {
  try {
    const raw = localStorage.getItem(PERSONA_HISTORY_KEY);
    const history = raw ? JSON.parse(raw) : [];
    history.push({ ts: Date.now(), ...entry });
    if (history.length > 50) history.splice(0, history.length - 50);
    localStorage.setItem(PERSONA_HISTORY_KEY, JSON.stringify(history));
  } catch {}
}

export function getPersonaHistory(): Array<{
  ts: number;
  type: string;
  score: number;
  trigger: string;
}> {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(PERSONA_HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

export function subscribePersonaHistory(callback: () => void): () => void {
  const handler = (e: StorageEvent) => {
    if (e.key === PERSONA_HISTORY_KEY || e.key === null) callback();
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}
