/**
 * 生成固定结构的虚构资料库，用于同条件性能基线。
 * 不使用真实简历、真实岗位或真实用户资料；所有内容为程序生成的占位文本。
 *
 * 用法：node scripts/perf/seed-library.mjs --size empty|small|large --dir <临时目录>
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PERF_FORMAT, PERF_OWNER, prepareFixtureRoot } from "./fixture-utils.mjs";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webDir = path.join(repoRoot, "apps", "web");
const OWNER = PERF_OWNER;
const DAY = 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const args = { size: "small", dir: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--size") args.size = argv[++i];
    else if (argv[i] === "--dir") args.dir = argv[++i];
  }
  return args;
}

const SIZES = {
  empty: { cases: 0, analyses: 0, history: 0, training: 0, evidence: 0, sessions: 0, withReports: false },
  small: { cases: 1, analyses: 12, history: 12, training: 12, evidence: 12, sessions: 3, withReports: true },
  large: {
    cases: 8,
    analyses: 1000,
    history: 1500,
    training: 1000,
    evidence: 1500,
    sessions: 120,
    extraReports: 2000,
    withReports: true,
  },
};

function iso(ms) {
  return new Date(ms).toISOString();
}

function reportId(kind, sourceId) {
  const digest = crypto.createHash("sha256").update(JSON.stringify([OWNER, kind, sourceId])).digest("hex").slice(0, 32);
  return `${kind}-${digest}`;
}

function markdown(id, title, createdAt, paragraphs) {
  const body = Array.from({ length: paragraphs }, (_, index) =>
    `## 练习记录 ${index + 1}\n\n这是虚构的性能基线文本，用于测量长文档读取与渲染。所有内容均为占位符，不对应任何真实经历。\n\n` +
    `- 观察：保持回答具体，说明个人贡献与结果。\n- 下一步：补充可验证的数据与背景。\n`
  ).join("\n");
  return `---\nreport_id: ${id}\nkind: ${id.split("-")[0]}\ncreated: ${createdAt}\n---\n\n# ${title}\n\n${body}\n---\n本地事实记录 / Local record. 仅整理已保存资料，未为本文额外调用 AI。\n来源 / Source: perf-fixture\n`;
}

function* chunk(items, size) {
  for (let index = 0; index < items.length; index += size) yield items.slice(index, index + size);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = SIZES[args.size];
  if (!config) throw new Error(`未知规模：${args.size}`);
  if (!args.dir) throw new Error("必须指定 --dir");
  const root = prepareFixtureRoot(args.dir);
  const dataDir = path.join(root, "data");
  const databaseDir = path.join(dataDir, "database");
  const reportsDir = path.join(dataDir, "reports");
  fs.mkdirSync(databaseDir, { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, "backups"), { recursive: true });
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "secrets.key"), crypto.randomBytes(32), { flag: "wx", mode: 0o600 });

  const dbPath = path.join(databaseDir, "mianjingbao.db");
  const url = `file:${dbPath}`;
  const prismaCli = path.join(path.dirname(require.resolve("prisma/package.json")), "build", "index.js");
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: webDir,
    env: { ...process.env, DATABASE_PROVIDER: "sqlite", DATABASE_URL: url, RUST_LOG: "info" },
    stdio: "pipe",
  });

  const { createClient } = await import("@libsql/client");
  const db = createClient({ url });
  const now = Date.now();
  const startAt = now - 365 * DAY;
  const statements = [];
  const push = (sql, argsList) => statements.push({ sql, args: argsList });

  push(
    `INSERT INTO "User" ("id","createdAt","email","name","locale","theme","themeColor","membershipTier","meta") VALUES (?,?,?,?,?,?,?,?,?)`,
    [OWNER, iso(startAt), "perf@mianjingbao.local", "性能基线用户", "zh-CN", "system", "indigo", "free", JSON.stringify({ localOwner: true })],
  );
  push(`INSERT INTO "AppConfig" ("id","key","value","category","updatedAt","createdAt") VALUES (?,?,?,?,?,?)`, [
    "cfg_local_user", "system.localUser", JSON.stringify(OWNER), "system", iso(now), iso(now),
  ]);
  push(`INSERT INTO "AppConfig" ("id","key","value","category","updatedAt","createdAt") VALUES (?,?,?,?,?,?)`, [
    "cfg_drafts", `desktop.drafts.${OWNER}`, "{}", "drafts", iso(now), iso(now),
  ]);

  const reportFiles = [];
  const addReport = (kind, sourceId, title, createdAt, sourceRoute, links) => {
    const id = reportId(kind, sourceId);
    const created = iso(createdAt);
    const body = markdown(id, title, created, 8);
    reportFiles.push({ id, body });
    push(
      `INSERT INTO "ReportDocument" ("id","createdAt","updatedAt","userId","kind","sourceId","title","fileName","markdown","revision","generatedRevision","sourceRoute","relatedLinksJson","status","titleCustomized","userEditedAt","deletedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, created, created, OWNER, kind, sourceId, title, `${id}.md`, body,
        crypto.createHash("sha256").update(body).digest("hex"), crypto.createHash("sha256").update(body).digest("hex"),
        sourceRoute, JSON.stringify(links), "active", 0, null, null],
    );
    return id;
  };

  const caseIds = [];
  for (let index = 0; index < config.cases; index += 1) {
    const id = `perf_case_${String(index + 1).padStart(3, "0")}`;
    caseIds.push(id);
    push(
      `INSERT INTO "PreparationCase" ("id","createdAt","updatedAt","company","role","status","currentStage","latestAnalysisId","currentTaskId","userId") VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [id, iso(startAt + index * DAY), iso(now - index * DAY), `虚构公司${index + 1}`, `虚构岗位${index + 1}`, "active", "training", "", "", OWNER],
    );
  }

  const analysisIds = [];
  const longTranscript = "候选回答片段。".repeat(400); // 约 2.8K 字符，模拟真实长转写。
  for (let index = 0; index < config.analyses; index += 1) {
    const id = `perf_analysis_${String(index + 1).padStart(5, "0")}`;
    analysisIds.push(id);
    const createdAt = startAt + Math.floor((index / Math.max(config.analyses, 1)) * 300 * DAY);
    const score = 55 + (index % 40);
    push(
      `INSERT INTO "Analysis" ("id","createdAt","overallScore","logic","expression","professionalism","structure","depth","summary","transcript","nextBestAction","strengths","weaknesses","suggestions","perQuestion","drillPlan","roleFitScore","userId") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, iso(createdAt), score, score - 3, score + 2, score - 1, score + 1, score - 2,
        `第 ${index + 1} 次虚构分析的总结，占位文本用于测量历史读取。`,
        longTranscript, "补充量化结果并说明个人贡献。",
        JSON.stringify(["回答结构清晰", "能说明背景", "有复盘意识"]),
        JSON.stringify(["缺少量化结果", "个人贡献不清", "边界条件未说明"]),
        JSON.stringify(["用 STAR 结构补充结果", "准备一个失败案例"]),
        JSON.stringify([]), JSON.stringify([{ type: "star_rewrite", task: "重写项目经历" }]), 60, OWNER],
    );
  }

  const historyIds = [];
  for (let index = 0; index < config.history; index += 1) {
    const id = `perf_history_${String(index + 1).padStart(5, "0")}`;
    historyIds.push(id);
    const createdAt = startAt + Math.floor((index / Math.max(config.history, 1)) * 350 * DAY);
    const type = ["analysis", "mock_interview", "sprint", "outcomes", "rejection_debrief"][index % 5];
    const analysisId = type === "analysis" && analysisIds.length ? analysisIds[index % analysisIds.length] : null;
    push(
      `INSERT INTO "HistoryRecord" ("id","createdAt","type","title","summary","score","detail","userId","analysisId") VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, iso(createdAt), type, `虚构${type}记录 ${index + 1}`, `第 ${index + 1} 条虚构历史摘要。`, 60 + (index % 30),
        JSON.stringify({ summary: "虚构总结", strengths: ["结构清晰"], weaknesses: ["缺少数据"], nextBestAction: "补充结果", status: "completed", interviewType: "technical", pressureMode: "standard" }),
        OWNER, analysisId],
    );
    if (config.withReports && index >= config.history - 100) {
      addReport("history", id, `虚构${type}记录 ${index + 1}`, createdAt, `/history?record=${id}`, [{ kind: "record", title: `虚构${type}记录 ${index + 1}`, href: `/history?record=${id}` }]);
    }
  }

  const taskIds = [];
  const completedTaskIds = [];
  for (let index = 0; index < config.training; index += 1) {
    const id = `perf_task_${String(index + 1).padStart(5, "0")}`;
    taskIds.push(id);
    const status = index % 5 === 0 ? "completed" : index % 5 === 1 ? "pending" : index % 5 === 2 ? "doing" : index % 5 === 3 ? "completed" : "skipped";
    if (status === "completed") completedTaskIds.push(id);
    const createdAt = startAt + Math.floor((index / Math.max(config.training, 1)) * 340 * DAY);
    const completedAt = status === "completed" ? iso(createdAt + DAY) : null;
    push(
      `INSERT INTO "TrainingPlan" ("id","createdAt","updatedAt","title","type","status","targetWeakness","tasks","preScore","postScore","sourceType","sourceId","weaknessDimension","taskType","difficulty","priority","feedback","nextAction","completedAt","description","skillKey","questionKind","questionText","sourceObservationId","rubricKey","rubricVersion","parentTaskId","caseId","userId") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, iso(createdAt), iso(createdAt + DAY), `虚构训练任务 ${index + 1}`, "skill", status, "depth", "[]",
        60, status === "completed" ? 70 + (index % 20) : 0, "analysis", analysisIds.length ? analysisIds[index % analysisIds.length] : "", "depth",
        "star_rewrite", "medium", index % 3 === 0 ? "high" : "medium",
        status === "completed" ? "scoreSource:ai_scored\nevidence:虚构训练证据，说明个人贡献与结果。" : "",
        "补充可验证的结果。", completedAt, "虚构训练说明，用于性能基线。", "personal_contribution", "original",
        "请说明你在项目中个人负责的部分和最终结果。", "", "personal_contribution", "v1", "",
        caseIds.length ? caseIds[index % caseIds.length] : null, OWNER],
    );
  }

  for (let index = 0; index < config.evidence; index += 1) {
    const taskId = completedTaskIds.length ? completedTaskIds[index % completedTaskIds.length] : taskIds[index % Math.max(taskIds.length, 1)];
    if (!taskId) break;
    const id = `perf_evidence_${String(index + 1).padStart(5, "0")}`;
    const createdAt = startAt + Math.floor((index / Math.max(config.evidence, 1)) * 340 * DAY) + DAY;
    push(
      `INSERT INTO "EvidenceChain" ("id","createdAt","userId","caseId","taskId","dimension","score","evidence","feedback","improvement","attemptFingerprint","attemptKind","sourceKind","scoreSource","rubricKey","rubricVersion","questionText","answerExcerpt","memoryStatus") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, iso(createdAt), OWNER, caseIds.length ? caseIds[index % caseIds.length] : "", taskId,
        ["logic", "expression", "professionalism", "structure", "depth"][index % 5], 60 + (index % 30),
        "虚构证据文本，说明个人贡献与可验证结果。", "反馈：补充量化结果更可信。", "下一步：补充结果指标。",
        `attempt_${index}`, index % 3 === 0 ? "transfer" : "original", "training_attempt", "ai_scored",
        "personal_contribution", "v1", "请说明个人贡献。", "我负责了缓存策略并说明结果。", "active"],
    );
    if (config.withReports) {
      addReport("training", id, `虚构训练报告 ${index + 1}`, createdAt, `/training-center?taskId=${taskId}`, [{ kind: "original", title: "原题练习", href: `/training-center?taskId=${taskId}` }]);
    }
  }

  for (let index = 0; index < config.sessions; index += 1) {
    const id = `perf_session_${String(index + 1).padStart(4, "0")}`;
    const createdAt = startAt + Math.floor((index / Math.max(config.sessions, 1)) * 300 * DAY);
    push(
      `INSERT INTO "InterviewSession" ("id","createdAt","updatedAt","userId","caseId","targetRole","mode","status","currentRound","totalRounds","overallScore","historyRecordId","pressureMode","interviewType","companyStyle") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, iso(createdAt), iso(createdAt + DAY), OWNER, caseIds.length ? caseIds[index % caseIds.length] : "", "虚构岗位", "technical", "completed", 6, 6, 70 + (index % 20), "", "standard", "technical", ""],
    );
    for (let round = 0; round < 6; round += 1) {
      push(
        `INSERT INTO "InterviewRound" ("id","createdAt","sessionId","roundIndex","question","answer","followUpQuestion","followUpType","followUpReason","score","feedback","improvementTip","dimensions") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [`${id}_r${round}`, iso(createdAt + round * 60_000), id, round, `虚构面试问题 ${round + 1}`, "虚构回答内容，用于性能基线。", "", "none", "", 70, "虚构反馈", "补充结果", "{}"],
      );
    }
    if (config.withReports) addReport("interview", id, `虚构模拟面试 ${index + 1}`, createdAt, `/mock-interview`, [{ kind: "record", title: "原面试记录", href: "/history" }]);
  }

  if (config.withReports) {
    for (let index = 0; index < (config.extraReports ?? 0); index += 1) {
      const sourceId = `perf_archive_${String(index + 1).padStart(5, "0")}`;
      addReport("history", sourceId, `虚构归档复盘 ${index + 1}`, startAt + Math.floor((index / config.extraReports) * 300 * DAY), `/history?record=${sourceId}`, [{ kind: "record", title: `虚构归档复盘 ${index + 1}`, href: `/history?record=${sourceId}` }]);
    }
  }

  for (const batch of chunk(statements, 400)) {
    await db.batch(batch.map((statement) => ({ sql: statement.sql, args: statement.args })), "write");
  }

  for (const report of reportFiles) {
    fs.writeFileSync(path.join(reportsDir, `${report.id}.md`), report.body, { mode: 0o600 });
  }

  for (let index = 0; index < 5; index += 1) {
    await db.execute({
      sql: `INSERT INTO "SkillProfile" ("id","createdAt","updatedAt","userId","skillKey","score","level","evidenceCount") VALUES (?,?,?,?,?,?,?,?)`,
      args: [`perf_skill_${index}`, iso(now - 30 * DAY), iso(now), OWNER, ["logic", "expression", "professionalism", "structure", "depth"][index], 60 + index, "developing", 10],
    });
  }
  await db.execute({
    sql: `INSERT INTO "CareerGoal" ("id","createdAt","updatedAt","userId","targetRole","targetCompany","targetIndustry","deadline","status") VALUES (?,?,?,?,?,?,?,?,?)`,
    args: ["perf_goal", iso(now - 10 * DAY), iso(now), OWNER, "虚构目标岗位", "虚构目标公司", "虚构行业", iso(now + 60 * DAY), "active"],
  });

  for (let index = 0; index < Math.min(50, config.history); index += 1) {
    await db.execute({
      sql: `INSERT INTO "SprintPlan" ("id","createdAt","updatedAt","company","role","sprintSummary","userId") VALUES (?,?,?,?,?,?,?)`,
      args: [`perf_sprint_${index}`, iso(now - index * DAY), iso(now - index * DAY), `虚构公司${index}`, `虚构岗位${index}`, "虚构冲刺总结", OWNER],
    });
    await db.execute({
      sql: `INSERT INTO "InterviewOutcome" ("id","createdAt","updatedAt","company","role","outcome","outcomeSummary","userId") VALUES (?,?,?,?,?,?,?,?)`,
      args: [`perf_outcome_${index}`, iso(now - index * DAY), iso(now - index * DAY), `虚构公司${index}`, `虚构岗位${index}`, "pending", "虚构结果总结", OWNER],
    });
    await db.execute({
      sql: `INSERT INTO "FailureDebrief" ("id","createdAt","company","role","round","biggestConcern","userId") VALUES (?,?,?,?,?,?,?)`,
      args: [`perf_debrief_${index}`, iso(now - index * DAY), `虚构公司${index}`, `虚构岗位${index}`, "technical", "虚构关注点", OWNER],
    });
  }

  const counts = {};
  for (const table of ["Analysis", "HistoryRecord", "TrainingPlan", "EvidenceChain", "ReportDocument", "InterviewSession", "PreparationCase"]) {
    const result = await db.execute(`SELECT COUNT(*) AS count FROM "${table}"`);
    counts[table] = Number(result.rows[0].count);
  }
  db.close();
  fs.writeFileSync(path.join(root, "perf-library.json"), JSON.stringify({ format: PERF_FORMAT, size: args.size, owner: OWNER, counts, generatedAt: new Date().toISOString() }, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ size: args.size, root, dataDir, counts }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
