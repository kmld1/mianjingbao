/**
 * 桌面本机草稿：随机端口导致 localStorage 按 origin 隔离，
 * 因此简历/JD 草稿、未完成会话和必要偏好统一落到本机 SQLite（AppConfig）。
 */
import { getAppConfig, setAppConfig } from "@/lib/server/config-service";
import { prisma } from "@/lib/prisma";

export interface JdDraft {
  company?: string;
  position?: string;
  location?: string;
  category?: string;
  content?: string;
}

export interface InterviewDraft {
  sessionId: string;
  answer?: string;
  round?: number;
}

export interface DesktopDrafts {
  resumeText?: string;
  resumeId?: string;
  jd?: JdDraft;
  jdId?: string;
  mockInterview?: { caseId?: string; sessionId: string } | null;
  mockInterviews?: Record<string, InterviewDraft>;
  trainingAnswers?: Record<string, string>;
  theme?: string;
  updatedAt?: string;
}

export type DesktopDraftPatch = Omit<Partial<DesktopDrafts>, "mockInterviews" | "trainingAnswers"> & {
  mockInterviews?: Record<string, InterviewDraft | null>;
  trainingAnswers?: Record<string, string | null>;
};

export class DraftValidationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "DraftValidationError";
  }
}

const MAX_TEXT_CHARS = 20_000;
const MAX_DRAFT_BYTES = 120_000;

function draftKey(userId: string): string {
  return `desktop.drafts.${userId}`;
}

function assertBounded(value: string | undefined, field: string): void {
  if (value !== undefined && value.length > MAX_TEXT_CHARS) {
    throw new DraftValidationError("DRAFT_TOO_LARGE", `${field} 超过本机草稿上限`);
  }
}

export async function getDrafts(userId: string): Promise<DesktopDrafts> {
  return getAppConfig<DesktopDrafts>(draftKey(userId), {});
}

function mergeEntries<T>(current: Record<string, T> | undefined, patch: Record<string, T | null> | undefined) {
  if (patch === undefined) return current;
  const next = new Map(Object.entries(current ?? {}));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return Object.fromEntries(next);
}

export interface MergeDraftOptions {
  /** Legacy migration may only fill fields that are still absent in SQLite. */
  onlyIfMissing?: boolean;
}

function mergeOnlyMissing<T extends object>(current: T | undefined, patch: T | undefined): T | undefined {
  if (patch === undefined) return current;
  const next = { ...(current ?? {}) } as T;
  for (const [key, value] of Object.entries(patch)) {
    if ((next as Record<string, unknown>)[key] === undefined) {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return next;
}

function fillOnlyMissing(current: DesktopDrafts, patch: DesktopDraftPatch): DesktopDrafts {
  const resumeIdAllowed = patch.resumeId !== undefined && current.resumeId === undefined &&
    (current.resumeText === undefined ||
      (patch.resumeText !== undefined && current.resumeText === patch.resumeText));
  const jdIdAllowed = patch.jdId !== undefined && current.jdId === undefined &&
    (current.jd?.content === undefined ||
      (patch.jd?.content !== undefined && current.jd.content === patch.jd.content));
  return {
    ...current,
    ...patch,
    resumeText: current.resumeText !== undefined ? current.resumeText : patch.resumeText ?? current.resumeText,
    resumeId: current.resumeId !== undefined ? current.resumeId : resumeIdAllowed ? patch.resumeId : current.resumeId,
    jd: mergeOnlyMissing(current.jd, patch.jd),
    jdId: current.jdId !== undefined ? current.jdId : jdIdAllowed ? patch.jdId : current.jdId,
    mockInterview: patch.mockInterview === undefined ? current.mockInterview : patch.mockInterview ?? undefined,
    mockInterviews: mergeEntries(current.mockInterviews, patch.mockInterviews),
    trainingAnswers: mergeEntries(current.trainingAnswers, patch.trainingAnswers),
  };
}

export async function mergeDrafts(
  userId: string,
  patch: DesktopDraftPatch,
  options: MergeDraftOptions = {},
): Promise<DesktopDrafts> {
  assertBounded(patch.resumeText, "简历草稿");
  assertBounded(patch.jd?.content, "JD 草稿");
  for (const answer of Object.values(patch.trainingAnswers ?? {})) assertBounded(answer ?? undefined, "训练作答草稿");
  for (const interview of Object.values(patch.mockInterviews ?? {})) assertBounded(interview?.answer, "面试作答草稿");

  const key = draftKey(userId);
  for (;;) {
    const row = await prisma.appConfig.findUnique({ where: { key }, select: { value: true } });
    if (!row) {
      await prisma.appConfig.upsert({
        where: { key },
        create: { key, value: "{}", category: "drafts" },
        update: { category: "drafts" },
      });
      continue;
    }
    let current: DesktopDrafts;
    try {
      current = JSON.parse(row.value) as DesktopDrafts ?? {};
    } catch {
      current = {};
    }
    const next: DesktopDrafts = options.onlyIfMissing
      ? fillOnlyMissing(current, patch)
      : {
          ...current,
          ...patch,
          jd: patch.jd === undefined ? current.jd : { ...current.jd, ...patch.jd },
          mockInterview: patch.mockInterview === undefined ? current.mockInterview : patch.mockInterview ?? undefined,
          mockInterviews: mergeEntries(current.mockInterviews, patch.mockInterviews),
          trainingAnswers: mergeEntries(current.trainingAnswers, patch.trainingAnswers),
        };
    if (JSON.stringify(next) === JSON.stringify(current)) return current;
    const saved: DesktopDrafts = { ...next, updatedAt: new Date().toISOString() };
    const value = JSON.stringify(saved);
    if (value.length > MAX_DRAFT_BYTES) {
      throw new DraftValidationError("DRAFT_TOO_LARGE", "本机草稿超过大小上限");
    }
    const updated = await prisma.appConfig.updateMany({ where: { key, value: row.value }, data: { value } });
    if (updated.count === 1) return saved;
  }
}

export interface AttachDraftIdResult {
  attached: boolean;
  drafts: DesktopDrafts;
}

function assertAttachInput(id: string, expectedText: string): void {
  if (typeof id !== "string" || id.length === 0 || id.length > 200) {
    throw new DraftValidationError("INVALID_DRAFT_ID", "草稿记录编号无效");
  }
  assertBounded(expectedText, "待绑定正文");
}

async function attachDraftId(
  userId: string,
  kind: "resume" | "jd",
  id: string,
  expectedText: string,
): Promise<AttachDraftIdResult> {
  assertAttachInput(id, expectedText);
  const key = draftKey(userId);
  for (;;) {
    const row = await prisma.appConfig.findUnique({ where: { key }, select: { value: true } });
    if (!row) {
      await prisma.appConfig.upsert({
        where: { key },
        create: { key, value: "{}", category: "drafts" },
        update: { category: "drafts" },
      });
      continue;
    }
    let current: DesktopDrafts;
    try {
      current = JSON.parse(row.value) as DesktopDrafts ?? {};
    } catch {
      current = {};
    }
    const currentText = kind === "resume" ? current.resumeText : current.jd?.content;
    const currentId = kind === "resume" ? current.resumeId : current.jdId;
    if (currentText !== expectedText) return { attached: false, drafts: current };
    if (currentId !== undefined && currentId !== "" && currentId !== id) {
      return { attached: false, drafts: current };
    }
    if (currentId === id) return { attached: true, drafts: current };

    const updatedAt = new Date().toISOString();
    const next: DesktopDrafts = kind === "resume"
      ? { ...current, resumeId: id, updatedAt }
      : { ...current, jdId: id, updatedAt };
    const value = JSON.stringify(next);
    if (value.length > MAX_DRAFT_BYTES) {
      throw new DraftValidationError("DRAFT_TOO_LARGE", "本机草稿超过大小上限");
    }
    const updated = await prisma.appConfig.updateMany({ where: { key, value: row.value }, data: { value } });
    if (updated.count === 1) return { attached: true, drafts: next };
  }
}

export function attachResumeId(userId: string, resumeId: string, expectedText: string) {
  return attachDraftId(userId, "resume", resumeId, expectedText);
}

export function attachJdId(userId: string, jdId: string, expectedContent: string) {
  return attachDraftId(userId, "jd", jdId, expectedContent);
}

export async function clearDrafts(userId: string): Promise<void> {
  await setAppConfig(draftKey(userId), {}, "drafts");
}
