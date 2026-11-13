import type { DesktopDraftPatch, DesktopDrafts, JdDraft } from "@/lib/server/draft-service";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useEffect, useState } from "react";

/**
 * 共享草稿写入队列。
 *
 * 连续输入在 250ms 窗口内合并为一次 PUT（不超过 5 次/秒）；读取、切页、
 * 提交、原生关闭与重启前通过 flushDesktopDrafts 强制排空。最后输入始终保留在
 * pending/unsaved 中，失败时不会丢弃，下一次写入或关闭重试会重新提交。
 */
const DRAFT_WRITE_INTERVAL_MS = 250;

let writes = Promise.resolve();
let pending: DesktopDraftPatch | undefined;
let unsaved: DesktopDraftPatch | undefined;
let retryable: DesktopDraftPatch | undefined;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let lastWriteStartedAt = 0;
let writeInFlight = false;
let forceFlush = false;
let pendingResolvers: Array<() => void> = [];
let closeFlush: Promise<void> | undefined;
const activeReads = new Set<{ patch?: DesktopDraftPatch }>();
const entryRevisions = new Map<string, symbol>();
let entryScope = Symbol();
const ENTRY_COLLECTIONS = ["trainingAnswers", "mockInterviews"] as const;
const closeFlushers = new Set<() => Promise<void>>();
export function registerDesktopDraftFlusher(flusher: () => Promise<void>) {
  closeFlushers.add(flusher);
  return () => { closeFlushers.delete(flusher); };
}

/** Callbacks owned by a departed page must not rewrite its saved draft later. */
export function invalidateDesktopDraftEntries() {
  entryScope = Symbol();
  entryRevisions.clear();
}
type EntryCollection = typeof ENTRY_COLLECTIONS[number];

function combine(previous: DesktopDraftPatch | undefined, patch: DesktopDraftPatch): DesktopDraftPatch {
  return {
    ...previous,
    ...patch,
    jd: patch.jd === undefined ? previous?.jd : { ...previous?.jd, ...patch.jd },
    mockInterviews: patch.mockInterviews === undefined ? previous?.mockInterviews : { ...previous?.mockInterviews, ...patch.mockInterviews },
    trainingAnswers: patch.trainingAnswers === undefined ? previous?.trainingAnswers : { ...previous?.trainingAnswers, ...patch.trainingAnswers },
  };
}

function withoutDeleted<T>(entries: Record<string, T | null> | undefined): Record<string, T> | undefined {
  if (entries === undefined) return undefined;
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, T] => entry[1] !== null));
}

function unwrittenEntries<T extends object>(unsaved: T | undefined, written: object | undefined): T | undefined {
  if (!unsaved || !written) return unsaved;
  const remaining = Object.entries(unsaved).filter(([key]) => !Object.hasOwn(written, key));
  return remaining.length ? Object.fromEntries(remaining) as T : undefined;
}

function unwrittenFields(previous: DesktopDraftPatch | undefined, written: DesktopDraftPatch) {
  if (!previous) return undefined;
  const remaining = {
    ...previous,
    jd: unwrittenEntries(previous.jd, written.jd),
    mockInterviews: unwrittenEntries(previous.mockInterviews, written.mockInterviews),
    trainingAnswers: unwrittenEntries(previous.trainingAnswers, written.trainingAnswers),
  };
  for (const key of ["resumeText", "resumeId", "jdId", "mockInterview", "theme", "updatedAt"] as const) {
    if (written[key] !== undefined) delete remaining[key];
  }
  return Object.values(remaining).some((value) => value !== undefined) ? remaining : undefined;
}

function clearFlushTimer() {
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
}

function startWrite() {
  if (writeInFlight || (!pending && !retryable)) return;
  clearFlushTimer();
  writeInFlight = true;
  lastWriteStartedAt = Date.now();
  forceFlush = false;
  // A new edit can correct a rejected batch; retain its other fields as well.
  const batch = pending ? combine(unsaved, pending) : retryable ?? {};
  pending = undefined;
  retryable = undefined;
  const resolvers = pendingResolvers;
  pendingResolvers = [];
  writes = writes.then(async () => {
    const body = JSON.stringify(batch);
    try {
      const response = await fetch("/api/desktop/drafts", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body,
        keepalive: new TextEncoder().encode(body).byteLength < 64 * 1024,
      });
      if (response.ok) {
        unsaved = unwrittenFields(unsaved, batch);
      } else {
        unsaved = combine(unsaved, batch);
        retryable = response.status >= 400 && response.status < 500 ? undefined : batch;
      }
    } catch {
      unsaved = combine(unsaved, batch);
      retryable = batch;
    } finally {
      for (const resolve of resolvers) resolve();
    }
  }).finally(() => {
    writeInFlight = false;
    if (forceFlush && (pending || retryable)) {
      startWrite();
    } else if (pending) {
      scheduleWrite();
    }
  });
}

function scheduleWrite() {
  if (flushTimer !== undefined || writeInFlight || !pending) return;
  const wait = Math.max(0, lastWriteStartedAt + DRAFT_WRITE_INTERVAL_MS - Date.now());
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    startWrite();
  }, wait);
}

/** 立即排空当前队列；已发出的请求完成后继续写下一批。 */
function flushNow() {
  forceFlush = true;
  clearFlushTimer();
  if (!writeInFlight) startWrite();
}

async function drainWrites() {
  let checkpoint: Promise<void>;
  do {
    checkpoint = writes;
    await checkpoint;
  } while (checkpoint !== writes);
}

async function flushQueue() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    flushNow();
    await drainWrites();
    if (!pending && !retryable) break;
  }
}

export async function loadDesktopDrafts({ requirePersistedRead = false } = {}): Promise<DesktopDrafts | null> {
  await flushQueue();
  const read: { patch?: DesktopDraftPatch } = {};
  activeReads.add(read);
  let drafts: DesktopDrafts | null = null;
  try {
    const response = await fetch("/api/desktop/drafts", { credentials: "include", cache: "no-store" });
    if (response.ok) {
      const json = await response.json();
      if (json?.success && json.data) drafts = json.data as DesktopDrafts;
    }
  } catch {} finally { activeReads.delete(read); }
  if (requirePersistedRead && drafts === null) return null;
  if (!unsaved && !pending && !read.patch) return drafts;
  const latest = combine(combine(combine(drafts ?? undefined, unsaved ?? {}), pending ?? {}), read.patch ?? {});
  return {
    ...latest,
    mockInterviews: withoutDeleted(latest.mockInterviews),
    trainingAnswers: withoutDeleted(latest.trainingAnswers),
  };
}

export function saveDesktopDraft(patch: DesktopDraftPatch): Promise<void> {
  for (const read of activeReads) read.patch = combine(read.patch, patch);
  for (const field of ENTRY_COLLECTIONS) {
    for (const key of Object.keys(patch[field] ?? {})) entryRevisions.set(`${field}:${key}`, Symbol());
  }
  pending = combine(pending, patch);
  const written = new Promise<void>((resolve) => { pendingResolvers.push(resolve); });
  scheduleWrite();
  return written;
}

/** Await a real SQLite write before reporting a manual save succeeded. */
export async function saveDesktopDraftConfirmed(patch: DesktopDraftPatch): Promise<void> {
  void saveDesktopDraft(patch);
  await flushDesktopDrafts();
}

async function attachDraftId(kind: "resume" | "jd", id: string, expectedText: string): Promise<boolean> {
  const response = await fetch("/api/desktop/drafts/attach-id", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ kind, id, expectedText }),
  });
  if (!response.ok) throw new Error("desktop_draft_id_attach_failed");
  const json = await response.json() as { success?: boolean; data?: { attached?: boolean } };
  return json.success === true && json.data?.attached === true;
}

export function attachResumeIdConfirmed(resumeId: string, expectedText: string): Promise<boolean> {
  return attachDraftId("resume", resumeId, expectedText);
}

export function attachJdIdConfirmed(jdId: string, expectedContent: string): Promise<boolean> {
  return attachDraftId("jd", jdId, expectedContent);
}

export function flushDesktopDrafts(): Promise<void> {
  if (closeFlush) return closeFlush;
  closeFlush = Promise.resolve().then(async () => {
    const queued = flushQueue();
    const results = await Promise.allSettled([...closeFlushers].map((flusher) => Promise.resolve().then(flusher)));
    await queued;
    // Async report saves can queue more input while the first drain is running.
    await flushQueue();
    if (unsaved || pending) throw new Error("desktop_drafts_not_saved");
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }).finally(() => { closeFlush = undefined; });
  return closeFlush;
}

const LEGACY_PERSONAL_KEYS = [
  "mianjingbao_resume_text",
  "mianjingbao_resume_id",
  "mianjingbao_jd_content",
  "mianjingbao_jd_id",
] as const;
const JD_DRAFT_FIELDS = ["company", "position", "location", "category", "content"] as const;

type LegacyRead = { ok: true; value: string | null } | { ok: false };

function readLegacy(key: string): LegacyRead {
  try {
    return { ok: true, value: localStorage.getItem(key) };
  } catch {
    return { ok: false };
  }
}

function removeLegacy(keys: readonly string[]) {
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // The cache is best-effort; the SQLite draft remains the source of truth.
  }
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parseLegacyJd(raw: string | null): JdDraft | undefined {
  if (raw === null) return undefined;
  if (raw === "") return { content: "" };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const jd: JdDraft = {};
      for (const field of JD_DRAFT_FIELDS) {
        if (typeof record[field] === "string") jd[field] = record[field] as string;
      }
      return Object.keys(jd).length > 0 ? jd : undefined;
    }
  } catch {
    // Older builds stored the raw JD text instead of a JSON object.
  }
  return { content: raw };
}

function clearTextFieldInCachedArray(key: string, field: string) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    let changed = false;
    const next = parsed.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const record = entry as Record<string, unknown>;
      if (!hasText(record[field])) return entry;
      changed = true;
      return { ...record, [field]: "" };
    });
    if (changed) localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // A malformed cache is left untouched instead of being discarded silently.
  }
}

function sanitizeDesktopPersonalCaches() {
  // Drill answers are migrated to the library by analysis-drills-client before their cache is removed.
  clearTextFieldInCachedArray("mianjingbao_analyses", "transcript");
}

let legacyMigration: Promise<void> | undefined;

/**
 * Older builds mirrored the resume/JD body into the renderer's localStorage.
 * The desktop runtime uses the SQLite draft queue instead; move any remaining
 * cache into SQLite first, confirm the queue drained, then remove the cache.
 */
export function ensureLegacyPersonalDraftsMigrated(): Promise<void> {
  if (!getDesktopBridge()) return Promise.resolve();
  if (!legacyMigration) {
    legacyMigration = Promise.resolve().then(async () => {
      const resumeText = readLegacy("mianjingbao_resume_text");
      const resumeId = readLegacy("mianjingbao_resume_id");
      const jdContent = readLegacy("mianjingbao_jd_content");
      const jdId = readLegacy("mianjingbao_jd_id");
      if (!resumeText.ok || !resumeId.ok || !jdContent.ok || !jdId.ok) {
        // A storage read error is not an empty cache; retry on the next mount.
        throw new Error("legacy_draft_read_failed");
      }
      const legacyJd = parseLegacyJd(jdContent.value);
      if (resumeText.value === null && resumeId.value === null && legacyJd === undefined && jdId.value === null) {
        sanitizeDesktopPersonalCaches();
        return;
      }

      const drafts = await loadDesktopDrafts({ requirePersistedRead: true });
      if (drafts === null) {
        // Never treat a failed draft read as a missing draft.
        throw new Error("desktop_drafts_read_failed");
      }
      const patch: DesktopDraftPatch = {};
      if (resumeText.value !== null && drafts.resumeText === undefined) patch.resumeText = resumeText.value;
      if (resumeId.value !== null && drafts.resumeId === undefined) patch.resumeId = resumeId.value;
      if (legacyJd !== undefined) {
        const jdPatch: JdDraft = {};
        for (const field of JD_DRAFT_FIELDS) {
          const value = legacyJd[field];
          if (value !== undefined && drafts.jd?.[field] === undefined) jdPatch[field] = value;
        }
        if (Object.keys(jdPatch).length > 0) patch.jd = jdPatch;
      }
      if (jdId.value !== null && drafts.jdId === undefined) patch.jdId = jdId.value;

      if (Object.keys(patch).length > 0) {
        // The server re-checks each field so an edit after this read is never overwritten.
        const response = await fetch("/api/desktop/drafts", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ ...patch, mode: "fill-missing" }),
        });
        if (!response.ok) throw new Error("legacy_draft_migration_failed");
      }
      removeLegacy(LEGACY_PERSONAL_KEYS);
      sanitizeDesktopPersonalCaches();
    }).finally(() => {
      legacyMigration = undefined;
    });
  }
  return legacyMigration;
}

export function captureDraftEntry<K extends EntryCollection>(field: K, key: string) {
  const revisionKey = `${field}:${key}`;
  const revision = entryRevisions.get(revisionKey);
  const scope = entryScope;
  return (value: NonNullable<DesktopDraftPatch[K]>[string]) => {
    if (scope === entryScope && revision === entryRevisions.get(revisionKey)) {
      void saveDesktopDraft({ [field]: { [key]: value } });
    }
  };
}

export function useTrainingAnswerDraft(taskId: string | undefined) {
  const [entry, setEntry] = useState<{ taskId: string; answer: string } | null>(null);
  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    void loadDesktopDrafts().then((drafts) => {
      if (cancelled) return;
      const answer = drafts?.trainingAnswers?.[taskId] ?? "";
      setEntry((current) => current?.taskId === taskId ? current : { taskId, answer });
    });
    return () => { cancelled = true; };
  }, [taskId]);
  const update = (answer: string) => {
    if (!taskId) return;
    setEntry({ taskId, answer });
    void saveDesktopDraft({ trainingAnswers: { [taskId]: answer || null } });
  };
  return [entry?.taskId === taskId ? entry?.answer ?? "" : "", update] as const;
}
