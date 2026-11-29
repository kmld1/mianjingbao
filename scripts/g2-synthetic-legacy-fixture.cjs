// G2 synthetic legacy fixture generator.
// Creates a deterministic, fully synthetic copy of the legacy Prisma schema and
// populates it with large-scale fake data for migration/rollback/performance tests.
// It never reads or writes the real user library. Run with Node >= 22 (node:sqlite).
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const outDir = process.argv[2];
if (!outDir) {
  console.error("Usage: node g2_synthetic_legacy_fixture.cjs <output-dir> <schema-db>");
  process.exit(2);
}
const schemaDb = process.argv[3] ? path.resolve(process.argv[3]) : path.join(outDir, "legacy-schema.db");
fs.mkdirSync(outDir, { recursive: true });

const dbPath = path.join(outDir, "legacy-large.db");
const corruptPath = path.join(outDir, "legacy-corrupt.db");
const reportsDir = path.join(outDir, "reports");
fs.mkdirSync(reportsDir, { recursive: true });
fs.copyFileSync(schemaDb, dbPath, fs.constants.COPYFILE_EXCL);

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA journal_mode = DELETE");

const BASE = Date.UTC(2026, 0, 1, 8, 0, 0);
const iso = (i) => new Date(BASE + i * 3723000).toISOString().replace("Z", "+00:00");
// Deliberate mixed legacy format: Prisma writes ISO+offset, raw SQL defaults write
// space-separated UTC without fractional seconds. The importer must tolerate both.
const legacyStamp = (i) => new Date(BASE + i * 3723000).toISOString().slice(0, 19).replace("T", " ");
const stamp = (i) => (i % 20 === 0 ? legacyStamp(i) : iso(i));
const J = (v) => JSON.stringify(v);
const SYN = "SYNTHETIC-FIXTURE-DO-NOT-USE";
const OWNER = "local_owner";
const OTHER = "fixture_other_owner";

const insert = (table, columns, rows) => {
  const sql = `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  const stmt = db.prepare(sql);
  db.exec("BEGIN");
  try {
    for (const row of rows) stmt.run(...columns.map((c) => (row[c] === undefined ? null : row[c])));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};
const count = {};
const record = (table, rows) => { count[table] = rows; };

// ---- owners ---------------------------------------------------------------
record("User", 2);
insert("User", ["id", "createdAt", "email", "name", "locale", "theme", "themeColor", "membershipTier", "meta"], [
  { id: OWNER, createdAt: stamp(0), email: null, name: "SYNTHETIC OWNER", locale: "zh-CN", theme: "system", themeColor: "emerald", membershipTier: "free", meta: J({ synthetic: true }) },
  { id: OTHER, createdAt: stamp(1), email: null, name: "SYNTHETIC OTHER OWNER", locale: "en", theme: "light", themeColor: "indigo", membershipTier: "pro", meta: J({ synthetic: true }) },
]);

// ---- resume / jd / preparation -------------------------------------------
record("Resume", 14);
insert("Resume", ["id", "createdAt", "updatedAt", "title", "content", "isDefault", "userId"], Array.from({ length: 14 }, (_, i) => ({
  id: `fx-resume-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1),
  title: `SYNTHETIC Resume ${i}`, content: `${SYN} candidate ${i}: backend engineer with Node.js/Redis experience.`,
  isDefault: i === 0 ? 1 : 0, userId: i < 12 ? OWNER : OTHER,
})));

record("JobDescription", 14);
insert("JobDescription", ["id", "createdAt", "updatedAt", "company", "position", "location", "category", "content", "userId"], Array.from({ length: 14 }, (_, i) => ({
  id: `fx-jd-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1),
  company: `SYNTHETIC Company ${i}`, position: i % 2 ? "Backend Engineer" : "Frontend Engineer",
  location: i % 3 === 0 ? null : "Beijing", category: i % 2 ? "backend" : "frontend",
  content: `${SYN} job description ${i}: design and ship services.`, userId: i < 12 ? OWNER : OTHER,
})));

record("PreparationCase", 8);
insert("PreparationCase", ["id", "createdAt", "updatedAt", "company", "role", "status", "currentStage", "latestAnalysisId", "currentTaskId", "userId", "resumeId", "jdId"], Array.from({ length: 8 }, (_, i) => ({
  id: `fx-case-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 2), company: `SYNTHETIC Company ${i}`,
  role: "Backend Engineer", status: i === 7 ? "archived" : "active", currentStage: i % 2 ? "training" : "analysis",
  latestAnalysisId: i < 4 ? `fx-analysis-${i}` : "", currentTaskId: i % 2 ? `fx-task-${i}` : "",
  userId: OWNER, resumeId: `fx-resume-${i}`, jdId: `fx-jd-${i}`,
})));

// ---- analysis / history ---------------------------------------------------
record("Analysis", 40);
insert("Analysis", ["id", "createdAt", "overallScore", "logic", "expression", "professionalism", "structure", "depth", "summary", "transcript", "strengths", "weaknesses", "suggestions", "perQuestion", "userId", "resumeId", "jdId", "caseId"], Array.from({ length: 40 }, (_, i) => ({
  id: `fx-analysis-${i}`, createdAt: stamp(i), overallScore: i % 9 === 0 ? 0 : 55 + (i % 40),
  logic: 50 + (i % 30), expression: 45 + (i % 35), professionalism: 60 + (i % 25), structure: 40 + (i % 40), depth: 55 + (i % 30),
  summary: `${SYN} analysis summary ${i}`, transcript: `${SYN} transcript ${i}`,
  strengths: J([`strength-${i}-a`, `strength-${i}-b`]), weaknesses: J([`weakness-${i}`]),
  suggestions: J([`suggestion-${i}`]), perQuestion: J([{ q: `question-${i}`, score: 60 + (i % 30) }]),
  userId: OWNER, resumeId: `fx-resume-${i % 12}`, jdId: `fx-jd-${i % 12}`, caseId: i < 4 ? `fx-case-${i}` : null,
})));

record("HistoryRecord", 40);
insert("HistoryRecord", ["id", "createdAt", "type", "title", "summary", "score", "detail", "userId", "analysisId"], Array.from({ length: 40 }, (_, i) => ({
  id: `fx-history-${i}`, createdAt: stamp(i), type: i % 2 ? "analysis" : "mock_interview",
  title: `${SYN} history ${i}`, summary: `${SYN} summary ${i}`, score: 50 + (i % 40),
  detail: J({ overallScore: 50 + (i % 40) }), userId: OWNER, analysisId: `fx-analysis-${i}`,
})));

// ---- interview ------------------------------------------------------------
record("InterviewSession", 12);
insert("InterviewSession", ["id", "createdAt", "updatedAt", "userId", "caseId", "targetRole", "jdSummary", "mode", "status", "currentRound", "totalRounds", "overallScore", "historyRecordId", "companyStyle"], Array.from({ length: 12 }, (_, i) => ({
  id: `fx-session-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1), userId: OWNER,
  caseId: i < 4 ? `fx-case-${i}` : "", targetRole: "Backend Engineer", jdSummary: `${SYN} jd`,
  mode: ["technical", "hr", "pressure"][i % 3], status: i % 4 === 3 ? "aborted" : i % 3 === 2 ? "completed" : "active",
  currentRound: i % 6, totalRounds: 6, overallScore: i % 3 === 2 ? 60 + i : null, historyRecordId: "",
  companyStyle: i % 2 ? "SYNTHETIC style" : "",
})));
record("InterviewRound", 72);
insert("InterviewRound", ["id", "createdAt", "sessionId", "roundIndex", "question", "answer", "followUpQuestion", "followUpType", "followUpReason", "score", "feedback", "improvementTip", "dimensions"], Array.from({ length: 72 }, (_, i) => ({
  id: `fx-round-${i}`, createdAt: stamp(i), sessionId: `fx-session-${Math.floor(i / 6)}`, roundIndex: i % 6,
  question: `${SYN} question ${i}`, answer: i % 7 === 0 ? "" : `${SYN} answer ${i}`,
  followUpQuestion: i % 3 === 0 ? `${SYN} follow-up ${i}` : "", followUpType: i % 3 === 0 ? "deepen" : "none",
  followUpReason: "", score: 40 + (i % 50), feedback: `${SYN} feedback ${i}`, improvementTip: "",
  dimensions: J({ logic: 40 + (i % 50), expression: 45 + (i % 40) }),
})));

record("InterviewQuestion", 30);
insert("InterviewQuestion", ["id", "createdAt", "category", "question", "intent", "answerFramework", "followUpDirs", "hints", "scoringCriteria", "visible", "status", "userId"], Array.from({ length: 30 }, (_, i) => ({
  id: `fx-question-${i}`, createdAt: stamp(i), category: ["behavioral", "technical", "project"][i % 3],
  question: `${SYN} interview question ${i}`, intent: `${SYN} intent`, answerFramework: `${SYN} framework`,
  followUpDirs: J([`dir-${i}`]), hints: J([`hint-${i}`]), scoringCriteria: J([`criterion-${i}`]),
  visible: 1, status: "published", userId: OWNER,
})));

// ---- training / evidence / skill -----------------------------------------
record("TrainingPlan", 2000);
insert("TrainingPlan", ["id", "createdAt", "updatedAt", "title", "type", "status", "targetWeakness", "tasks", "preScore", "postScore", "userId", "sourceType", "sourceId", "weaknessDimension", "taskType", "difficulty", "priority", "skillKey", "questionKind", "questionText", "rubricKey", "rubricVersion", "parentTaskId", "caseId"], Array.from({ length: 2000 }, (_, i) => ({
  id: `fx-task-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1), title: `${SYN} training ${i}`, type: "training",
  status: ["pending", "doing", "completed"][i % 3], targetWeakness: ["structure", "depth", "expression"][i % 3],
  tasks: J([]), preScore: i % 100, postScore: (i * 7) % 100, userId: OWNER,
  sourceType: i % 5 === 0 ? "skill_practice" : "", sourceId: i % 5 === 0 ? `fx-evidence-${i}` : "",
  weaknessDimension: ["structure", "depth", "expression"][i % 3], taskType: ["star_rewrite", "technical_explain"][i % 2],
  difficulty: ["easy", "medium", "hard"][i % 3], priority: ["low", "medium", "high"][i % 3],
  skillKey: `skill_${i % 20}`, questionKind: ["original", "revision", "alternate"][i % 3],
  questionText: `${SYN} question text ${i}`, rubricKey: "rubric_v2", rubricVersion: "2.0",
  parentTaskId: i % 3 === 1 ? `fx-task-${i - 1}` : "", caseId: i < 100 ? `fx-case-${i % 8}` : null,
})));

record("EvidenceChain", 10000);
insert("EvidenceChain", ["id", "createdAt", "userId", "caseId", "taskId", "dimension", "score", "evidence", "feedback", "improvement", "questionFingerprint", "attemptFingerprint", "attemptKind", "sourceKind", "scoreSource", "rubricKey", "rubricVersion", "rubricBreakdownJson", "questionText", "answerExcerpt", "questionDifficulty", "scorerProviderId", "scorerModel", "memoryStatus", "userNote"], Array.from({ length: 10000 }, (_, i) => ({
  id: `fx-evidence-${i}`, createdAt: stamp(i), userId: OWNER, caseId: i < 500 ? `fx-case-${i % 8}` : "",
  taskId: `fx-task-${i % 2000}`, dimension: ["structure", "depth", "expression"][i % 3], score: i % 101,
  evidence: `${SYN} evidence ${i}`, feedback: `${SYN} feedback ${i}`, improvement: `${SYN} improvement ${i}`,
  questionFingerprint: `qfp-${i}`, attemptFingerprint: `afp-${i}`, attemptKind: ["initial", "revision", "alternate"][i % 3],
  sourceKind: i % 5 === 0 ? "training_attempt" : "analysis", scoreSource: "deterministic",
  rubricKey: "rubric_v2", rubricVersion: "2.0", rubricBreakdownJson: J({ total: i % 101 }),
  questionText: `${SYN} evidence question ${i}`, answerExcerpt: `${SYN} excerpt ${i}`,
  questionDifficulty: ["easy", "medium", "hard"][i % 3], scorerProviderId: i % 4 === 0 ? "legacy-ai" : "",
  scorerModel: i % 4 === 0 ? "synthetic-model" : "", memoryStatus: ["active", "corrected", "excluded", "paused"][i % 7 === 0 ? 1 : 0],
  userNote: "",
})));

record("SkillProfile", 20);
insert("SkillProfile", ["id", "createdAt", "updatedAt", "userId", "skillKey", "score", "level", "evidenceCount"], Array.from({ length: 20 }, (_, i) => ({
  id: `fx-skill-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1), userId: OWNER, skillKey: `skill_${i}`,
  score: 40 + (i * 3) % 60, level: ["developing", "strong", "weak"][i % 3], evidenceCount: 10 + i,
})));

record("Mission", 30);
insert("Mission", ["id", "createdAt", "updatedAt", "userId", "date", "title", "summary", "status", "completion", "meta"], Array.from({ length: 30 }, (_, i) => ({
  id: `fx-mission-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1), userId: OWNER,
  date: new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10), title: `${SYN} mission ${i}`,
  summary: `${SYN} mission summary`, status: i % 4 === 3 ? "completed" : "active", completion: (i * 11) % 101,
  meta: J({ source: "fallback" }),
})));
record("MissionStep", 90);
insert("MissionStep", ["id", "createdAt", "missionId", "sort", "title", "description", "kind", "taskId", "status", "meta"], Array.from({ length: 90 }, (_, i) => ({
  id: `fx-step-${i}`, createdAt: stamp(i), missionId: `fx-mission-${Math.floor(i / 3)}`, sort: i % 3,
  title: `${SYN} step ${i}`, description: `${SYN} step description`, kind: ["training", "review", "mock"][i % 3],
  taskId: `fx-task-${i % 2000}`, status: ["pending", "done", "skipped"][i % 3], meta: J({}),
})));

// ---- reports / logs / config ---------------------------------------------
const KINDS = ["analysis", "interview", "training", "history", "skill"];
record("ReportDocument", 500);
const reportRows = Array.from({ length: 500 }, (_, i) => {
  const kind = KINDS[i % KINDS.length];
  const id = `fx-report-${i}`;
  const markdown = `---\nreport_id: ${id}\nkind: ${kind}\ncreated: ${iso(i)}\nsynthetic: true\n---\n\n# ${SYN} report ${i}\n`;
  fs.writeFileSync(path.join(reportsDir, `${id}.md`), markdown, "utf8");
  return {
    id, createdAt: stamp(i), updatedAt: stamp(i + 1), userId: OWNER, kind, sourceId: `fx-source-${i}`,
    title: `${SYN} report ${i}`, fileName: `${id}.md`, markdown, revision: `rev-${i}`, generatedRevision: `rev-${i}`,
    sourceRoute: `/${kind}/fx-source-${i}`, relatedLinksJson: J([]), status: i % 17 === 0 ? "deleted" : "active",
    titleCustomized: 0, userEditedAt: i % 5 === 0 ? stamp(i) : null, deletedAt: i % 17 === 0 ? stamp(i) : null,
  };
});
insert("ReportDocument", ["id", "createdAt", "updatedAt", "userId", "kind", "sourceId", "title", "fileName", "markdown", "revision", "generatedRevision", "sourceRoute", "relatedLinksJson", "status", "titleCustomized", "userEditedAt", "deletedAt"], reportRows);

record("AiCallLog", 3000);
insert("AiCallLog", ["id", "createdAt", "userId", "requestId", "endpoint", "taskType", "providerId", "model", "modelTier", "isFallback", "promptTokens", "completionTokens", "totalTokens", "estimatedCostCNY", "usageStatus", "costStatus", "requestCount", "latencyMs", "success", "errorCode", "routeReason"], Array.from({ length: 3000 }, (_, i) => {
  const usage = i % 3;
  return {
    id: `fx-aicall-${i}`, createdAt: stamp(i), userId: OWNER, requestId: `req-${i}`,
    endpoint: "analyze", taskType: ["analysis", "match", "interview", "training"][i % 4],
    providerId: i % 2 ? "openai" : "ollama", model: i % 2 ? "synthetic-cloud" : "synthetic-local",
    modelTier: i % 3 ? "flash" : "pro", isFallback: i % 11 === 0 ? 1 : 0,
    promptTokens: usage === 2 ? null : 100 + i, completionTokens: usage === 2 ? null : 50 + (i % 90),
    totalTokens: usage === 2 ? null : 150 + i + (i % 90),
    estimatedCostCNY: usage === 2 ? null : Math.round((i % 1000) / 100) / 100,
    usageStatus: ["complete", "partial", "unavailable"][usage],
    costStatus: usage === 2 ? "unknown" : "estimated", requestCount: 1, latencyMs: 200 + (i % 3000),
    success: i % 13 === 0 ? 0 : 1, errorCode: i % 13 === 0 ? "AI_TIMEOUT" : "",
    routeReason: i % 13 === 0 ? "primary_failed" : "",
  };
}));

record("EventLog", 1000);
insert("EventLog", ["id", "createdAt", "event", "meta", "userId"], Array.from({ length: 1000 }, (_, i) => ({
  id: `fx-event-${i}`, createdAt: stamp(i), event: ["training_task_completed", "analysis_commit", "session_restore"][i % 3],
  meta: J({ synthetic: true, index: i }), userId: OWNER,
})));

record("AppConfig", 10);
insert("AppConfig", ["id", "key", "value", "category", "updatedAt", "createdAt"], Array.from({ length: 10 }, (_, i) => ({
  id: `fx-config-${i}`, key: i === 0 ? "ai.providers" : `synthetic.key.${i}`,
  value: i === 0 ? J([{ id: "synthetic-local", type: "ollama", networkScope: "local", baseURL: "http://127.0.0.1:11434/v1", model: "synthetic" }]) : J({ synthetic: true }),
  category: i === 0 ? "ai" : "general", updatedAt: stamp(i), createdAt: stamp(i),
})));

record("FeedbackRecord", 50);
insert("FeedbackRecord", ["id", "createdAt", "understood", "useful", "continueUse", "comment", "userId"], Array.from({ length: 50 }, (_, i) => ({
  id: `fx-feedback-${i}`, createdAt: stamp(i), understood: 1, useful: i % 2, continueUse: 1,
  comment: `${SYN} feedback ${i}`, userId: OWNER,
})));

record("Notification", 100);
insert("Notification", ["id", "createdAt", "userId", "type", "title", "content", "status"], Array.from({ length: 100 }, (_, i) => ({
  id: `fx-notification-${i}`, createdAt: stamp(i), userId: OWNER, type: "system",
  title: `${SYN} notification ${i}`, content: `${SYN} body`, status: "pending",
})));

record("Session", 5);
insert("Session", ["id", "createdAt", "userId", "tokenHash", "expiresAt"], Array.from({ length: 5 }, (_, i) => ({
  id: `fx-session-auth-${i}`, createdAt: stamp(i), userId: OWNER, tokenHash: `hash-${i}`, expiresAt: iso(i + 100),
})));

record("Subscription", 2);
insert("Subscription", ["id", "createdAt", "updatedAt", "userId", "tier", "status", "startAt", "expiresAt"], Array.from({ length: 2 }, (_, i) => ({
  id: `fx-subscription-${i}`, createdAt: stamp(i), updatedAt: stamp(i + 1), userId: OWNER,
  tier: "pro", status: "active", startAt: iso(i), expiresAt: iso(i + 365),
})));

db.exec("PRAGMA optimize");

// ---- verification ---------------------------------------------------------
const fk = db.prepare("PRAGMA foreign_key_check").all();
const counts = {};
for (const name of Object.keys(count)) {
  counts[name] = db.prepare(`select count(*) c from "${name}"`).get().c;
}
const jsonWarnings = [];
for (const [table, cols] of [["TrainingPlan", ["tasks"]], ["Analysis", ["strengths", "weaknesses", "suggestions", "perQuestion"]], ["ReportDocument", ["relatedLinksJson"]], ["AppConfig", ["value"]]]) {
  for (const row of db.prepare(`select id, ${cols.map((c) => `"${c}"`).join(",")} from "${table}" limit 50`).all()) {
    for (const c of cols) {
      try { JSON.parse(row[c]); } catch { jsonWarnings.push(`${table}.${c} ${row.id}`); }
    }
  }
}
db.close();

// ---- corrupt variant for failure injection -------------------------------
fs.copyFileSync(dbPath, corruptPath, fs.constants.COPYFILE_EXCL);
const bad = new DatabaseSync(corruptPath);
const corruption = bad.prepare('UPDATE "TrainingPlan" SET "tasks" = ? WHERE "id" = ?')
  .run("{not-json", "fx-task-5");
bad.close();
if (corruption.changes !== 1) throw new Error("Expected to corrupt exactly one synthetic training task");

const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const reportFiles = fs.readdirSync(reportsDir).length;
const fingerprint = {
  schemaSha256: sha(schemaDb),
  largeDbSha256: sha(dbPath),
  corruptDbSha256: sha(corruptPath),
  largeDbBytes: fs.statSync(dbPath).size,
  corruptDbBytes: fs.statSync(corruptPath).size,
  reportFiles,
  counts,
  totalRows: Object.values(counts).reduce((a, b) => a + b, 0),
  foreignKeyViolations: fk.length,
  jsonWarnings,
  generatedAt: new Date().toISOString(),
  note: "Synthetic fixture only. No real user data. Mixed datetime formats are intentional.",
};
fs.writeFileSync(path.join(outDir, "fixture-fingerprint.json"), JSON.stringify(fingerprint, null, 2) + "\n", "utf8");
console.log(JSON.stringify(fingerprint, null, 2));
if (fk.length) process.exitCode = 3;
if (jsonWarnings.length) process.exitCode = 4;
