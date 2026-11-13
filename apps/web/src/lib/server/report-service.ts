import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "../prisma";
import { resolveDataDirectory } from "./db-config";

type ReportKind = "interview" | "training" | "history";
export interface ReportLink {
  kind: "original" | "transfer" | "revision" | "task" | "record";
  title: string;
  href: string;
}
export interface ReportEntry {
  id: string;
  title: string;
  kind: ReportKind;
  createdAt: string;
  sourceId: string;
  fileName: string;
  sourceRoute: string;
  relatedLinks: ReportLink[];
  edited: boolean;
  deleted: boolean;
}
export interface ReportDocument extends ReportEntry {
  markdown: string;
  revision: string;
}

interface ReportBuild {
  title: string;
  createdAt: Date;
  body: string;
  sourceRoute: string;
  relatedLinks: ReportLink[];
}

interface ReportRow {
  id: string;
  createdAt: Date;
  userId: string;
  kind: string;
  sourceId: string;
  title: string;
  fileName: string;
  markdown: string;
  revision: string;
  generatedRevision: string;
  sourceRoute: string;
  relatedLinksJson: string;
  status: string;
  titleCustomized: boolean;
  userEditedAt: Date | null;
  deletedAt: Date | null;
}

const REPORT_ID = /^(interview|training|history)-[a-f0-9]{32}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const locks = new Map<string, Promise<unknown>>();

export class ReportError extends Error {
  constructor(public code: "report_conflict" | "report_unavailable" | "report_too_large" | "report_title_invalid") {
    super(code);
  }
}

function revision(markdown: string) {
  return crypto.createHash("sha256").update(markdown).digest("hex");
}

function reportId(userId: string, kind: ReportKind, sourceId: string) {
  return `${kind}-${revision(JSON.stringify([userId, kind, sourceId])).slice(0, 32)}`;
}

function links(value: string): ReportLink[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ReportLink => Boolean(item && typeof item === "object" &&
      typeof (item as ReportLink).kind === "string" && typeof (item as ReportLink).title === "string" &&
      typeof (item as ReportLink).href === "string" && (item as ReportLink).href.startsWith("/"))).slice(0, 12);
  } catch { return []; }
}

type ReportEntryRow = Pick<ReportRow,
  "id" | "title" | "kind" | "createdAt" | "sourceId" | "fileName" | "sourceRoute" | "relatedLinksJson" | "status" | "userEditedAt">;

const REPORT_ENTRY_SELECT = {
  id: true, title: true, kind: true, createdAt: true, sourceId: true, fileName: true,
  sourceRoute: true, relatedLinksJson: true, status: true, userEditedAt: true,
} as const;

function entry(row: ReportEntryRow): ReportEntry {
  return {
    id: row.id, title: row.title, kind: row.kind as ReportKind, createdAt: row.createdAt.toISOString(),
    sourceId: row.sourceId, fileName: row.fileName, sourceRoute: row.sourceRoute,
    relatedLinks: links(row.relatedLinksJson), edited: Boolean(row.userEditedAt),
    deleted: row.status === "deleted",
  };
}

function document(row: ReportRow, markdown: string): ReportDocument {
  return { ...entry(row), markdown, revision: row.revision };
}

async function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(id) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  locks.set(id, current);
  try { return await current; }
  finally { if (locks.get(id) === current) locks.delete(id); }
}

async function reportPath(id: string) {
  if (!REPORT_ID.test(id)) throw new ReportError("report_unavailable");
  const directory = path.join(resolveDataDirectory(), "reports");
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ReportError("report_unavailable");
  return path.join(directory, `${id}.md`);
}

async function readFile(file: string): Promise<string | null> {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new ReportError("report_unavailable");
    if (stat.size > MAX_BYTES) throw new ReportError("report_too_large");
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeFileAtomic(file: string, markdown: string) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, markdown, { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function findRow(id: string) {
  return await prisma.reportDocument.findUnique({ where: { id } }) as ReportRow | null;
}

/** 文件是用户可直接编辑的副本；外部改动同步回数据库，避免下一次自动刷新覆盖。 */
async function readDocument(row: ReportRow): Promise<ReportDocument> {
  const file = await reportPath(row.id);
  let markdown = await readFile(file);
  if (markdown === null) {
    await writeFileAtomic(file, row.markdown);
    markdown = row.markdown;
  }
  if (markdown !== row.markdown) {
    row.markdown = markdown;
    row.revision = revision(markdown);
    row.userEditedAt = new Date();
    await prisma.reportDocument.update({
      where: { id: row.id },
      data: { markdown, revision: row.revision, userEditedAt: row.userEditedAt },
    });
  }
  return document(row, markdown);
}

function generatedMarkdown(id: string, title: string, kind: ReportKind, createdAt: Date, sourceId: string, body: string) {
  return `---\nreport_id: ${id}\nkind: ${kind}\ncreated: ${createdAt.toISOString()}\n---\n\n# ${plain(title)}\n\n${body}\n\n---\n本地事实记录 / Local record. 仅整理已保存资料，未为本文额外调用 AI。\n来源 / Source: ${plain(sourceId)}\n`;
}

function plain(value: unknown): string {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/\\/g, "\\\\").replace(/([`*_{}[\]#!<>|])/g, "\\$1");
}

function json(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; }
  catch { return {}; }
}

function section(title: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  const content = Array.isArray(value)
    ? value.map((item) => `- ${plain(typeof item === "object" ? JSON.stringify(item) : item)}`).join("\n")
    : typeof value === "object"
      ? Object.entries(value).map(([key, item]) => `- ${plain(key)}: ${plain(typeof item === "object" ? JSON.stringify(item) : item)}`).join("\n")
      : plain(value);
  return content ? `## ${title}\n\n${content}\n\n` : "";
}

function roundSections(rounds: unknown): string {
  if (!Array.isArray(rounds)) return "";
  return rounds.map((round, index) => {
    const row = round as Record<string, unknown>;
    return `### ${index + 1}. ${plain(row.question || "Question")}\n\n` +
      section("回答 / Answer", row.answer || "未作答 / Not answered") +
      section("已存评分 / Saved score", row.answer ? row.score : undefined) +
      section("反馈 / Feedback", row.feedback) + section("下一步 / Next step", row.improvementTip);
  }).join("");
}

async function upsertReport(userId: string, kind: ReportKind, sourceId: string, build: ReportBuild, options: { force?: boolean } = {}) {
  const id = reportId(userId, kind, sourceId);
  return serial(id, async () => {
    let row = await findRow(id);
    if (row && row.userId !== userId) throw new ReportError("report_unavailable");
    if (row?.status === "deleted" && !options.force) return null;
    if (row?.status === "active" && options.force) return readDocument(row);

    const title = row?.titleCustomized ? row.title : build.title;
    const createdAt = row?.createdAt ?? build.createdAt;
    const markdown = generatedMarkdown(id, title, kind, createdAt, sourceId, build.body);
    const next = {
      title, markdown, revision: revision(markdown), generatedRevision: revision(markdown),
      sourceRoute: build.sourceRoute, relatedLinksJson: JSON.stringify(build.relatedLinks.slice(0, 12)),
    };

    if (!row) {
      const file = await reportPath(id);
      const existing = await readFile(file);
      const initialMarkdown = existing ?? markdown;
      row = await prisma.reportDocument.create({
        data: {
          id, userId, kind, sourceId, fileName: `${id}.md`, createdAt,
          ...next, markdown: initialMarkdown, revision: revision(initialMarkdown),
          status: "active", titleCustomized: false, userEditedAt: existing !== null && existing !== markdown ? new Date() : null, deletedAt: null,
        },
      }) as ReportRow;
      if (existing === null) await writeFileAtomic(file, markdown);
      return document(row, initialMarkdown);
    }

    const file = await reportPath(id);
    const fileMarkdown = await readFile(file);
    if (fileMarkdown !== null && fileMarkdown !== row.markdown) {
      // 外部编辑器改过正文：先同步，自动流程不再覆盖。
      row.markdown = fileMarkdown;
      row.revision = revision(fileMarkdown);
      row.userEditedAt = new Date();
      await prisma.reportDocument.update({
        where: { id },
        data: { markdown: row.markdown, revision: row.revision, userEditedAt: row.userEditedAt, status: "active", deletedAt: null },
      });
    }

    // 旧 AppConfig 迁移可能把 revision 填成 generatedRevision；正文哈希才是编辑依据。
    const actualRevision = revision(row.markdown);
    const userEdited = Boolean(row.userEditedAt) || actualRevision !== row.generatedRevision;
    if (row.revision !== actualRevision || (userEdited && !row.userEditedAt)) {
      row = await prisma.reportDocument.update({ where: { id }, data: {
        revision: actualRevision, ...(userEdited && !row.userEditedAt ? { userEditedAt: new Date() } : {}),
      } }) as ReportRow;
    }
    const contentChanged = row.markdown !== markdown;
    const metadataChanged = row.sourceRoute !== next.sourceRoute || row.relatedLinksJson !== next.relatedLinksJson;
    if (options.force || (!userEdited && contentChanged)) {
      await writeFileAtomic(file, markdown);
      row = await prisma.reportDocument.update({
        where: { id },
        data: {
          ...next, status: "active", deletedAt: null,
          userEditedAt: options.force ? null : row.userEditedAt,
        },
      }) as ReportRow;
      return document(row, markdown);
    }
    if (metadataChanged) {
      row = await prisma.reportDocument.update({
        where: { id },
        data: { sourceRoute: next.sourceRoute, relatedLinksJson: next.relatedLinksJson },
      }) as ReportRow;
    }
    if (fileMarkdown === null) await writeFileAtomic(file, row.markdown);
    return document(row, row.markdown);
  });
}

function relatedLink(kind: ReportLink["kind"], title: string, taskId: string): ReportLink {
  return { kind, title, href: `/training-center?taskId=${encodeURIComponent(taskId)}` };
}

async function trainingLinks(userId: string, task: { id: string; title: string; questionKind: string; parentTaskId: string }) {
  const rows = await prisma.trainingPlan.findMany({
    where: { userId, OR: [
      { id: task.id },
      ...(task.parentTaskId ? [{ id: task.parentTaskId }] : []),
      { parentTaskId: task.id },
    ] },
    select: { id: true, title: true, questionKind: true, parentTaskId: true },
    take: 12,
  });
  const byId = new Map(rows.map((item) => [item.id, item]));
  const links: ReportLink[] = [];
  const push = (id: string) => {
    const item = byId.get(id);
    if (!item || links.some((link) => link.href.endsWith(encodeURIComponent(item.id)))) return;
    const kind = item.questionKind === "transfer" ? "transfer" : item.questionKind === "revision" ? "revision" : item.questionKind === "original" ? "original" : "task";
    links.push(relatedLink(kind, item.title, item.id));
  };
  push(task.id);
  push(task.parentTaskId);
  for (const item of rows) if (item.parentTaskId === task.id) push(item.id);
  return links;
}

export async function ensureInterviewReport(userId: string, sessionId: string, options: { force?: boolean } = {}) {
  const session = await prisma.interviewSession.findFirst({ where: { id: sessionId, userId, status: "completed" }, include: { rounds: { orderBy: { roundIndex: "asc" } } } });
  if (!session) return null;
  const history = session.historyRecordId ? await prisma.historyRecord.findFirst({ where: { id: session.historyRecordId, userId } }) : null;
  const detail = json(history?.detail);
  const body = section("岗位 / Role", session.targetRole) + section("模式 / Mode", session.mode) +
    section("已存总分 / Saved overall score", session.overallScore ?? undefined) +
    section("总结 / Summary", detail.summary || history?.summary || "未保存完整 AI 总评；以下为实际作答与已存逐轮反馈。 / No final AI assessment was saved; the recorded rounds follow.") +
    section("优势 / Strengths", detail.strengths) + section("待改进 / Areas to practice", detail.weaknesses) +
    section("建议 / Suggestions", detail.suggestions) + section("下一步 / Next step", detail.nextBestAction) +
    "## 面试过程 / Interview rounds\n\n" + roundSections(session.rounds);
  const historyHref = session.historyRecordId ? `/history?record=${encodeURIComponent(session.historyRecordId)}` : "";
  const relatedLinks: ReportLink[] = historyHref ? [{ kind: "record", title: history?.title || "原面试记录", href: historyHref }] : [];
  return upsertReport(userId, "interview", session.id, {
    title: `${session.targetRole || "模拟面试 / Mock interview"} · ${session.mode}`,
    createdAt: session.updatedAt,
    body,
    sourceRoute: historyHref || `/mock-interview${session.caseId ? `?caseId=${encodeURIComponent(session.caseId)}` : ""}`,
    relatedLinks,
  }, options);
}

export async function ensureTrainingReport(userId: string, taskId: string, attemptId?: string, options: { force?: boolean } = {}) {
  const task = await prisma.trainingPlan.findFirst({ where: { id: taskId, userId, status: "completed" } });
  if (!task) return null;
  const observation = await prisma.evidenceChain.findFirst({
    where: { userId, taskId, memoryStatus: { not: "deleted" }, ...(attemptId ? { id: attemptId } : {}) },
    orderBy: { createdAt: "desc" },
  });
  if (attemptId && !observation) return null;
  const preparationCase = task.caseId ? await prisma.preparationCase.findFirst({ where: { id: task.caseId, userId } }) : null;
  const body = section("岗位 / Role", preparationCase ? `${preparationCase.company} · ${preparationCase.role}` : undefined) +
    section("训练目标 / Goal", task.targetWeakness) + section("题目 / Question", observation?.questionText || task.questionText || task.description) +
    section("已存回答片段 / Saved answer excerpt", observation?.answerExcerpt) +
    section("评分来源 / Score source", observation?.scoreSource || "legacy / 旧记录，评分来源未标记") +
    section("已存评分 / Saved score", observation?.score ?? (task.postScore > 0 ? task.postScore : undefined)) +
    section("标准 / Rubric", observation?.rubricKey ? `${observation.rubricKey} · ${observation.rubricVersion || "unknown"}` : undefined) +
    section("作答类型 / Attempt", observation?.attemptKind || task.questionKind) +
    section("观察 / Observation", observation?.evidence) + section("反馈 / Feedback", observation?.feedback || task.feedback) +
    section("下一步 / Next step", observation?.improvement || task.nextAction);
  const relatedLinks = await trainingLinks(userId, task);
  return upsertReport(userId, "training", observation?.id || task.id, {
    title: task.title,
    createdAt: observation?.createdAt || task.completedAt || task.updatedAt,
    body,
    sourceRoute: `/training-center?taskId=${encodeURIComponent(task.id)}`,
    relatedLinks,
  }, options);
}

export async function ensureHistoryReport(userId: string, historyId: string, options: { force?: boolean } = {}) {
  const history = await prisma.historyRecord.findFirst({ where: { id: historyId, userId }, include: { analysis: true } });
  if (!history) return null;
  const linked = await prisma.interviewSession.findFirst({ where: { userId, historyRecordId: historyId, status: "completed" }, select: { id: true } });
  if (linked) return ensureInterviewReport(userId, linked.id, options);
  const detail = json(history.detail);
  const analysis = history.analysis?.userId === userId ? history.analysis : null;
  const body = section("记录类型 / Type", history.type) + section("已存评分 / Saved score", history.score > 0 ? history.score : undefined) +
    section("总结 / Summary", history.summary) + section("优势 / Strengths", detail.strengths) +
    section("待改进 / Areas to practice", detail.weaknesses) + section("下一步 / Next step", detail.nextBestAction || analysis?.nextBestAction) +
    roundSections(detail.rounds) + (!detail.rounds && analysis ? section("已存分析 / Saved analysis", analysis.summary) + section("建议 / Suggestions", analysis.suggestions) : "");
  return upsertReport(userId, "history", history.id, {
    title: history.title,
    createdAt: history.createdAt,
    body,
    sourceRoute: `/history?record=${encodeURIComponent(history.id)}`,
    relatedLinks: [{ kind: "record", title: history.title, href: `/history?record=${encodeURIComponent(history.id)}` }],
  }, options);
}

interface BackfillProgress {
  phase: number;
  afterId: string;
  boundaries: string[];
}

/** 显式写操作：每次只补有限来源，用数据库检查点在退出/重启后续进。GET 不调用它。 */
export async function backfillMissingReports(userId: string, options: { limit?: number; restart?: boolean } = {}) {
  return serial(`backfill:${userId}`, async () => {
    const limit = Math.max(1, Math.min(Math.floor(Number.isFinite(options.limit) ? options.limit! : 12), 20));
    const key = `reports.backfill.v1.${revision(userId)}`;
    const saved = await prisma.appConfig.findUnique({ where: { key }, select: { value: true } });
    const parsed = json(saved?.value);
    let progress: BackfillProgress | null = Number.isInteger(parsed.phase) && Number(parsed.phase) >= 0 && Number(parsed.phase) <= 4 &&
      typeof parsed.afterId === "string" && Array.isArray(parsed.boundaries) && parsed.boundaries.length === 4 &&
      parsed.boundaries.every((value) => typeof value === "string")
      ? parsed as unknown as BackfillProgress : null;
    if (!progress || (progress.phase === 4 && options.restart)) {
      const bounds = await Promise.all([
        prisma.interviewSession.findFirst({ where: { userId }, orderBy: { id: "desc" }, select: { id: true } }),
        prisma.evidenceChain.findFirst({ where: { userId }, orderBy: { id: "desc" }, select: { id: true } }),
        prisma.trainingPlan.findFirst({ where: { userId }, orderBy: { id: "desc" }, select: { id: true } }),
        prisma.historyRecord.findFirst({ where: { userId }, orderBy: { id: "desc" }, select: { id: true } }),
      ]);
      progress = { phase: 0, afterId: "", boundaries: bounds.map((row) => row?.id ?? "") };
    }
    const checkpoint = () => prisma.appConfig.upsert({ where: { key },
      create: { key, value: JSON.stringify(progress), category: "report_backfill" },
      update: { value: JSON.stringify(progress) },
    });
    // 先保存快照上界，进程在第一批中断也能继续同一轮。
    await checkpoint();
    let processed = 0;
    let created = 0;
    while (progress.phase < 4 && processed < limit) {
      const phase = progress.phase;
      const kind = phase === 0 ? "interview" : phase === 3 ? "history" : "training";
      const remaining = limit - processed;
      const sourceFilter = Prisma.sql`s."userId" = ${userId} AND s."id" > ${progress.afterId} AND s."id" <= ${progress.boundaries[phase]}`;
      // 任何已有 tombstone 均算已处理；仅旧迁移丢失的元数据允许安全补齐。
      const missing = Prisma.sql`(NOT EXISTS (SELECT 1 FROM "ReportDocument" r WHERE r."userId" = ${userId} AND r."kind" = ${kind} AND r."sourceId" = s."id")
        OR EXISTS (SELECT 1 FROM "ReportDocument" r WHERE r."userId" = ${userId} AND r."kind" = ${kind} AND r."sourceId" = s."id" AND r."status" = 'active' AND r."sourceRoute" = ''))`;
      let rows: Array<{ id: string; taskId: string }>;
      if (phase === 0) rows = await prisma.$queryRaw`SELECT s."id", '' AS "taskId" FROM "InterviewSession" s
        WHERE ${sourceFilter} AND s."status" = 'completed' AND ${missing} ORDER BY s."id" ASC LIMIT ${remaining}`;
      else if (phase === 1) rows = await prisma.$queryRaw`SELECT s."id", s."taskId" FROM "EvidenceChain" s
        WHERE ${sourceFilter} AND s."memoryStatus" != 'deleted' AND ${missing}
        AND EXISTS (SELECT 1 FROM "TrainingPlan" t WHERE t."id" = s."taskId" AND t."userId" = ${userId} AND t."status" = 'completed')
        ORDER BY s."id" ASC LIMIT ${remaining}`;
      else if (phase === 2) rows = await prisma.$queryRaw`SELECT s."id", '' AS "taskId" FROM "TrainingPlan" s
        WHERE ${sourceFilter} AND s."status" = 'completed' AND ${missing}
        AND NOT EXISTS (SELECT 1 FROM "EvidenceChain" e WHERE e."userId" = ${userId} AND e."taskId" = s."id")
        ORDER BY s."id" ASC LIMIT ${remaining}`;
      else rows = await prisma.$queryRaw`SELECT s."id", '' AS "taskId" FROM "HistoryRecord" s
        WHERE ${sourceFilter} AND ${missing}
        AND NOT EXISTS (SELECT 1 FROM "InterviewSession" i WHERE i."userId" = ${userId} AND i."historyRecordId" = s."id" AND i."status" = 'completed')
        ORDER BY s."id" ASC LIMIT ${remaining}`;
      for (const source of rows) {
        const report = phase === 0 ? await ensureInterviewReport(userId, source.id)
          : phase === 1 ? await ensureTrainingReport(userId, source.taskId, source.id)
          : phase === 2 ? await ensureTrainingReport(userId, source.id)
          : await ensureHistoryReport(userId, source.id);
        if (report) created += 1;
        processed += 1;
        progress.afterId = source.id;
        await checkpoint();
      }
      if (rows.length < remaining) {
        progress.phase += 1;
        progress.afterId = "";
        await checkpoint();
      }
    }
    return { processed, created, more: progress.phase < 4 };
  });
}

export interface ReportListPage {
  reports: ReportEntry[];
  deleted: ReportEntry[];
  nextCursor: string | null;
  nextDeletedCursor: string | null;
  total: number;
  deletedTotal: number;
}

const REPORT_PAGE_MAX = 200;
const DELETED_REPORT_LIMIT = 100;

function encodeReportCursor(row: { createdAt: Date; id: string }, scope: string) {
  return Buffer.from(JSON.stringify([row.createdAt.toISOString(), row.id, scope])).toString("base64url");
}

function decodeReportCursor(cursor: string | undefined, scope: string) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string" || typeof parsed[1] !== "string" || parsed[2] !== scope) return null;
    const createdAt = new Date(parsed[0]);
    if (Number.isNaN(createdAt.getTime()) || !parsed[1]) return null;
    return { createdAt, id: parsed[1] };
  } catch {
    return null;
  }
}

/**
 * 报告列表只读现有文档，不再在每次页面读取时逐条生成与读取全文。
 * 新文档在训练/面试/历史写入时生成；列表按 createdAt+id 稳定游标分页。
 */
export async function listReportPage(
  userId: string,
  options: { limit?: number; cursor?: string; kind?: ReportKind; search?: string; deletedCursor?: string; deletedOnly?: boolean } = {},
): Promise<ReportListPage> {
  const limit = Math.max(1, Math.min(Math.floor(Number.isFinite(options.limit) ? options.limit! : 100), REPORT_PAGE_MAX));
  const search = options.search?.trim().slice(0, 200) ?? "";
  const scope = JSON.stringify([userId, "active", options.kind ?? "all", search]);
  const deletedScope = JSON.stringify([userId, "deleted"]);
  const cursor = decodeReportCursor(options.cursor, scope);
  const deletedCursor = decodeReportCursor(options.deletedCursor, deletedScope);
  const cursorWhere = (value: typeof cursor) => value ? {
        OR: [
          { createdAt: { lt: value.createdAt } },
          { createdAt: value.createdAt, id: { lt: value.id } },
        ],
      } : {};
  const activeWhere = { userId, status: "active", ...(options.kind ? { kind: options.kind } : {}),
    ...(search ? { OR: [{ title: { contains: search } }, { fileName: { contains: search } }] } : {}),
  };
  const [rows, deletedRows, total, deletedTotal] = await Promise.all([
    options.deletedOnly ? [] : prisma.reportDocument.findMany({
      where: { AND: [activeWhere, cursorWhere(cursor)] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      select: REPORT_ENTRY_SELECT,
    }),
    prisma.reportDocument.findMany({
      where: { userId, status: "deleted", ...cursorWhere(deletedCursor) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: DELETED_REPORT_LIMIT + 1,
      select: REPORT_ENTRY_SELECT,
    }),
    options.deletedOnly ? 0 : prisma.reportDocument.count({ where: activeWhere }),
    prisma.reportDocument.count({ where: { userId, status: "deleted" } }),
  ]);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    reports: pageRows.map(entry),
    deleted: deletedRows.slice(0, DELETED_REPORT_LIMIT).map(entry),
    nextCursor: hasMore ? encodeReportCursor(pageRows[pageRows.length - 1], scope) : null,
    nextDeletedCursor: deletedRows.length > DELETED_REPORT_LIMIT ? encodeReportCursor(deletedRows[DELETED_REPORT_LIMIT - 1], deletedScope) : null,
    total, deletedTotal,
  };
}

/** 兼容内部调用与测试：返回全部现有文档（不含正文），不做懒生成。 */
export async function listReports(userId: string): Promise<ReportEntry[]> {
  const [active, deleted] = await Promise.all([
    prisma.reportDocument.findMany({
      where: { userId, status: "active" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: REPORT_ENTRY_SELECT,
    }),
    prisma.reportDocument.findMany({
      where: { userId, status: "deleted" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: REPORT_ENTRY_SELECT,
    }),
  ]);
  return [...active, ...deleted]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .map(entry);
}

export async function readReport(userId: string, id: string): Promise<ReportDocument | null> {
  if (!REPORT_ID.test(id)) return null;
  return serial(id, async () => {
    const row = await findRow(id);
    if (!row || row.userId !== userId || row.status !== "active") return null;
    const actualRevision = revision(row.markdown);
    if (row.revision !== actualRevision || (!row.userEditedAt && actualRevision !== row.generatedRevision)) {
      row.revision = actualRevision;
      if (actualRevision !== row.generatedRevision) row.userEditedAt ??= new Date();
      await prisma.reportDocument.update({ where: { id }, data: { revision: row.revision, userEditedAt: row.userEditedAt } });
    }
    return readDocument(row);
  });
}

export async function saveReport(userId: string, id: string, markdown: string, expectedRevision: string) {
  if (!REPORT_ID.test(id)) return null;
  if (Buffer.byteLength(markdown) > MAX_BYTES) throw new ReportError("report_too_large");
  return serial(id, async () => {
    const row = await findRow(id);
    if (!row || row.userId !== userId || row.status !== "active") return null;
    const current = await readDocument(row);
    if (current.revision !== expectedRevision) throw new ReportError("report_conflict");
    const file = await reportPath(id);
    const nextRevision = revision(markdown);
    await writeFileAtomic(file, markdown);
    const updated = await prisma.reportDocument.update({
      where: { id },
      data: { markdown, revision: nextRevision, userEditedAt: new Date() },
    }) as ReportRow;
    return document(updated, markdown);
  });
}

export async function renameReport(userId: string, id: string, title: string, expectedRevision: string) {
  if (!REPORT_ID.test(id)) return null;
  const clean = String(title ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) throw new ReportError("report_title_invalid");
  return serial(id, async () => {
    const row = await findRow(id);
    if (!row || row.userId !== userId || row.status !== "active") return null;
    const current = await readDocument(row);
    if (current.revision !== expectedRevision) throw new ReportError("report_conflict");
    const markdown = /^# .*$/m.test(current.markdown)
      ? current.markdown.replace(/^# .*$/m, () => `# ${plain(clean)}`)
      : `# ${plain(clean)}\n\n${current.markdown}`;
    const nextRevision = revision(markdown);
    await writeFileAtomic(await reportPath(id), markdown);
    const updated = await prisma.reportDocument.update({
      where: { id },
      data: {
        title: clean, titleCustomized: true, markdown, revision: nextRevision,
        ...(row.userEditedAt ? {} : { generatedRevision: nextRevision }),
      },
    }) as ReportRow;
    return document(updated, markdown);
  });
}

export async function deleteReport(userId: string, id: string, expectedRevision: string) {
  if (!REPORT_ID.test(id)) return null;
  return serial(id, async () => {
    const row = await findRow(id);
    if (!row || row.userId !== userId || row.status !== "active") return null;
    const current = await readDocument(row);
    if (!expectedRevision || current.revision !== expectedRevision) throw new ReportError("report_conflict");
    await fs.unlink(await reportPath(id)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    const updated = await prisma.reportDocument.update({
      where: { id },
      data: {
        status: "deleted", deletedAt: new Date(), markdown: "", revision: "", generatedRevision: "",
        userEditedAt: null,
      },
    }) as ReportRow;
    return entry(updated);
  });
}

export async function regenerateReport(userId: string, id: string) {
  if (!REPORT_ID.test(id)) return null;
  const row = await findRow(id);
  if (!row || row.userId !== userId) return null;
  // 重复恢复请求不能覆盖已经恢复后继续手工编辑的正文。
  if (row.status === "active") return readReport(userId, id);
  if (row.kind === "interview") return ensureInterviewReport(userId, row.sourceId, { force: true });
  if (row.kind === "training") {
    // 训练报告的 sourceId 通常是一次作答；旧数据也可能直接是任务 ID。
    const observation = await prisma.evidenceChain.findFirst({ where: { id: row.sourceId, userId } });
    if (observation) return ensureTrainingReport(userId, observation.taskId, observation.id, { force: true });
    return ensureTrainingReport(userId, row.sourceId, undefined, { force: true });
  }
  return ensureHistoryReport(userId, row.sourceId, { force: true });
}

export async function captureHistoryReport(userId: string, historyId: string) {
  try { return await ensureHistoryReport(userId, historyId); }
  catch { console.error("[reports] history_report_pending"); return null; }
}

export async function captureTrainingReport(userId: string, taskId: string, attemptId?: string) {
  try { return await ensureTrainingReport(userId, taskId, attemptId); }
  catch { console.error("[reports] training_report_pending"); return null; }
}

export async function captureInterviewReport(userId: string, sessionId: string) {
  try { return await ensureInterviewReport(userId, sessionId); }
  catch { console.error("[reports] interview_report_pending"); return null; }
}
