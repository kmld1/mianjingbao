import type { FeedbackEntry } from "./types";

const FEEDBACK_KEY = "mianjingbao_feedback";

export const APP_VERSION = "1.0.0-rc1";

export function saveFeedback(entry: FeedbackEntry): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(FEEDBACK_KEY);
    const entries: FeedbackEntry[] = raw ? JSON.parse(raw) : [];
    entries.push(entry);
    if (entries.length > 200) entries.splice(0, entries.length - 200);
    localStorage.setItem(FEEDBACK_KEY, JSON.stringify(entries));
  } catch {}
}
