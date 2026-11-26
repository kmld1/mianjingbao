import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getStoredAttempt, type RequestAttemptRecord } from "./request-attempt-service";

const EVENT = "quota_action_attempt";
const FAILURE_TTL_MS = 10 * 60 * 1000;

interface AnalysisAttemptKey {
  id: string;
  userId: string;
  actionId: string;
  action: "analysis" | "match_analysis";
  fingerprint: string;
}

type AnalysisAttempt = RequestAttemptRecord & { fingerprint?: string };

export class AnalysisRequestConflict extends Error {
  constructor() {
    super("analysis_request_conflict");
  }
}

export function analysisAttemptKey(userId: string, actionId: string | undefined, input: unknown[], action: AnalysisAttemptKey["action"] = "analysis") {
  if (!actionId) return undefined;
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return { id: "analysis_attempt_" + digest([userId, actionId]), userId, actionId, action, fingerprint: digest(input) };
}

async function readCurrent(key: AnalysisAttemptKey, db: Prisma.TransactionClient) {
  const row = await db.eventLog.findUnique({ where: { id: key.id, userId: key.userId, event: EVENT } });
  if (!row) return null;
  const attempt = JSON.parse(row.meta) as AnalysisAttempt;
  if (attempt.fingerprint !== key.fingerprint) throw new AnalysisRequestConflict();
  return attempt;
}

export async function getAnalysisAttempt(key: AnalysisAttemptKey | undefined) {
  if (!key) return null;
  const attempt = await readCurrent(key, prisma) ?? await getStoredAttempt(key.userId, key.actionId);
  if (attempt?.status === "failed" && Date.now() - attempt.createdAt >= FAILURE_TTL_MS) return null;
  return attempt;
}

function record(key: AnalysisAttemptKey, status: "success" | "failed"): AnalysisAttempt {
  return { status, action: key.action, actionId: key.actionId, createdAt: Date.now(), fingerprint: key.fingerprint };
}

async function insertAttempt(db: Prisma.TransactionClient, key: AnalysisAttemptKey, value: AnalysisAttempt) {
  return db.$executeRaw`
    INSERT INTO "EventLog" ("id", "userId", "event", "meta")
    VALUES (${key.id}, ${key.userId}, ${EVENT}, ${JSON.stringify(value)})
    ON CONFLICT ("id") DO UPDATE SET "meta"=excluded."meta"
    WHERE "EventLog"."userId"=excluded."userId" AND "EventLog"."event"=excluded."event"
      AND json_extract("EventLog"."meta", '$.status')='failed'
      AND json_extract("EventLog"."meta", '$.fingerprint')=${key.fingerprint}
  `;
}

export async function recordAnalysisFailure(key: AnalysisAttemptKey | undefined, error: string) {
  if (key) await insertAttempt(prisma, key, { ...record(key, "failed"), error });
}

export async function commitAnalysisResult<T extends object>(
  key: AnalysisAttemptKey | undefined,
  write: (db: Prisma.TransactionClient) => Promise<{ data: T; historyId?: string }>,
): Promise<{ data: T; historyId?: string }> {
  return prisma.$transaction(async (db) => {
    if (!key) return write(db);

    // The first statement is a write. SQLite serializes it with other publishers.
    // The provisional event only becomes visible with the analysis and its result.
    const pending = record(key, "success");
    if (!(await insertAttempt(db, key, pending))) {
      const previous = await readCurrent(key, db);
      if (previous?.status !== "success" || !previous.data) throw new AnalysisRequestConflict();
      return { data: previous.data as T };
    }
    const result = await write(db);
    await db.eventLog.update({
      where: { id: key.id },
      data: { meta: JSON.stringify({ ...pending, data: result.data }) },
    });
    return result;
  });
}
