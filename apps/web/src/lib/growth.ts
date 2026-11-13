import type { PMFSignal } from "./types";

const REMINDER_KEY = "mianjingbao_reminder_log";

const PMF_SIGNALS_KEY = "mianjingbao_pmf_signals";

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function shouldShowReminder(type: string): boolean {
  if (!isBrowser()) return false;
  try {
    const raw = localStorage.getItem(REMINDER_KEY);
    if (!raw) return true;
    const logs: { ts: number; type: string; dismissed: boolean; acted: boolean }[] = JSON.parse(raw);
    const recent = logs.filter((l) => l.type === type && Date.now() - l.ts < 3600000);
    return recent.length === 0;
  } catch {
    return true;
  }
}

export function saveReminderLog(log: { ts: number; type: string; dismissed: boolean; acted: boolean }): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(REMINDER_KEY);
    const logs = raw ? JSON.parse(raw) : [];
    logs.push(log);
    if (logs.length > 200) logs.splice(0, logs.length - 200);
    localStorage.setItem(REMINDER_KEY, JSON.stringify(logs));
  } catch {}
}

export function savePMFSignal(signal: PMFSignal): void {
  if (!isBrowser()) return;
  try {
    const raw = localStorage.getItem(PMF_SIGNALS_KEY);
    const signals: PMFSignal[] = raw ? JSON.parse(raw) : [];
    signals.push(signal);
    if (signals.length > 200) signals.splice(0, signals.length - 200);
    localStorage.setItem(PMF_SIGNALS_KEY, JSON.stringify(signals));
  } catch {}
}
