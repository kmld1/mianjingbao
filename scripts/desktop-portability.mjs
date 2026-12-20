// Exercise the CLI on a brand-new fictional library, never an application profile.
// node scripts/desktop-portability.mjs <cli> <new-directory> <schema> [input.mjbbackup]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const [binary, folder, schemaText, input] = process.argv.slice(2);
assert.ok(binary && folder && /^(10|11)$/.test(schemaText), "Missing CLI, new folder or schema");
const cli = realpathSync(binary);
const schema = Number(schemaText);
mkdirSync(resolve(folder));
const root = realpathSync(folder);
const migrations = fileURLToPath(new URL("../apps/desktop/src-tauri/migrations/", import.meta.url));
const digest = (data, alg = "sha256") => createHash(alg).update(data).digest("hex");
const timestamp = "2026-06-22T08:00:00.000+00:00";
const resume = "全栈实习生。团队完成了检索模块，支持笔记召回。";
const jd = "实现 AI 检索服务。请说明个人贡献与效果验证方法。";
const answers = ["团队实现了检索模块。", "我负责接口校验，用固定请求复核分页边界。"];
const questions = ["介绍检索项目。", "哪一部分由你负责？"];
const markdown = `# 青禾示例 · 技术面试\n\n${answers.join("\n\n")}\n\n## 下一步\n\n复核边界与备选方案。\n`;
const filename = "fictional-review.md";

function command(action, library, ...args) {
  const raw = execFileSync(cli, [action, "--library", library, ...args], {encoding: "utf8", timeout: 90000});
  const value = JSON.parse(raw);
  assert.equal(value.ok, true);
  return value;
}

function fresh(name) {
  const library = join(root, name);
  mkdirSync(library);
  new DatabaseSync(join(library, "mianjingbao-v3.db")).close();
  const status = command("status", library);
  assert.equal(status.schemaVersion, schema);
  assert.equal(status.counts.resumes, 0);
  return library;
}

function seed(library) {
  const db = new DatabaseSync(command("status", library).database);
  const owner = "local_owner";
  const dates = {created_at: timestamp, updated_at: timestamp};
  const insert = (table, data) => {
    const keys = Object.keys(data);
    db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`)
      .run(...Object.values(data));
  };
  db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  insert("resume", {id:"cv", owner_id:owner, title:"全栈实习生", content:resume, is_default:1, ...dates});
  insert("job_description", {id:"job", owner_id:owner, company:"青禾示例", position:"AI 应用开发", content:jd, ...dates});
  insert("preparation_case", {id:"role", owner_id:owner, company:"青禾示例", role:"AI 应用开发", resume_id:"cv", jd_id:"job", ...dates});
  insert("interview_session", {id:"sample", owner_id:owner, case_id:"role", target_role:"AI 应用开发", jd_summary:jd,
    status:"completed", total_rounds:2, current_round:2, overall_score:65, history_record_id:"log", ...dates});
  for (const [i, answer] of answers.entries()) {
    insert("interview_round", {id:"round"+i, session_id:"sample", round_index:i, question:questions[i], answer,
      follow_up_question:questions[i+1] || "", score:55+20*i, ...dates});
    insert("evidence_chain", {id:"e"+i, owner_id:owner, case_id:"role", task_id:"sample", dimension:"interview", score:55+20*i,
      attempt_fingerprint:"session:sample:round:"+i, source_kind:"interview", question_text:questions[i], answer_excerpt:answer, created_at:timestamp});
    insert("memory_item", {id:"memory"+i, owner_id:owner, layer:"episodic", kind:"answer", content:answer,
      source_kind:"evidence", source_id:"e"+i, evidence_ids_json:JSON.stringify(["e"+i]), evidence_count:1,
      status:i ? "confirmed" : "disputed", user_confirmed:i, ...dates});
  }
  insert("history_record", {id:"log", owner_id:owner, type:"interview", title:"示例面试", score:65,
    detail_json:JSON.stringify({sessionId:"sample"}), created_at:timestamp});
  insert("draft", {id:"unsubmitted", owner_id:owner, kind:"resume", entity_id:"new",
    content_json:JSON.stringify({content:"未提交的练习草稿"}), updated_at:timestamp});
  mkdirSync(join(library, "reports"), {recursive:true});
  writeFileSync(join(library, "reports", filename), markdown, {flag:"wx"});
  insert("report_document", {id:"review", owner_id:owner, kind:"interview", source_id:"sample", title:"示例复盘",
    file_name:filename, markdown, revision:"fixed-revision", ...dates});
  insert("report_file", {document_id:"review", relative_path:"reports/"+filename, sha256:digest(markdown), bytes:Buffer.byteLength(markdown)});
  db.exec("COMMIT");
  db.close();
}

function verify(library) {
  const status = command("recover", library);
  assert.equal(status.schemaVersion, schema);
  const db = new DatabaseSync(status.database, {readOnly:true});
  const one = sql => Object.values(db.prepare(sql).get())[0];
  assert.equal(one("PRAGMA integrity_check"), "ok");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const applied = db.prepare("SELECT version,checksum,success FROM _sqlx_migrations ORDER BY version").all();
  assert.equal(applied.length, schema);
  for (const row of applied) {
    const name = readdirSync(migrations).find(n => n.startsWith(String(row.version).padStart(4, "0") + "_"));
    const sql = readFileSync(join(migrations, name));
    assert.ok(!sql.includes(13), "SQLx files must use LF");
    assert.equal(row.success, 1);
    assert.equal(Buffer.from(row.checksum).toString("hex"), digest(sql,"sha384"));
  }
  const role = db.prepare(`SELECT r.content AS cv,j.content AS jd FROM preparation_case p
    JOIN resume r ON r.id=p.resume_id JOIN job_description j ON j.id=p.jd_id WHERE p.id='role'`).get();
  assert.equal(role.cv, resume);
  assert.equal(role.jd, jd);
  const rows = db.prepare(`SELECT r.answer,r.question,e.answer_excerpt,m.status,m.user_confirmed FROM interview_session s
    JOIN interview_round r ON r.session_id=s.id JOIN evidence_chain e ON e.task_id=s.id
      AND e.attempt_fingerprint='session:sample:round:'||r.round_index
    JOIN memory_item m ON json_extract(m.evidence_ids_json,'$[0]')=e.id
    JOIN history_record h ON h.id=s.history_record_id AND json_extract(h.detail_json,'$.sessionId')=s.id
    WHERE s.case_id='role' ORDER BY r.round_index`).all();
  assert.deepEqual(rows.map(r=>r.answer),answers);
  assert.deepEqual(rows.map(r=>r.answer_excerpt),answers);
  assert.deepEqual(rows.map(r=>r.question),questions);
  assert.deepEqual(rows.map(r=>r.status),["disputed","confirmed"]);
  assert.deepEqual(rows.map(r=>r.user_confirmed),[0,1]);
  assert.equal(one("SELECT json_extract(content_json,'$.content') FROM draft WHERE id='unsubmitted'"),"未提交的练习草稿");
  const report = db.prepare("SELECT * FROM report_document d JOIN report_file f ON d.id=f.document_id WHERE d.source_id='sample'").get();
  assert.equal(report.markdown,markdown);
  assert.equal(report.sha256,digest(markdown));
  assert.equal(report.file_name,filename);
  assert.equal(report.bytes,Buffer.byteLength(markdown));
  assert.equal(digest(readFileSync(join(library,"reports",filename))),report.sha256);
  if (schema >= 11) assert.equal(one("SELECT count(*) FROM provider_grant"),0);
  db.close();
  console.log(JSON.stringify({platform:process.platform,arch:process.arch,schema,rounds:rows.length,report:report.sha256,integrity:"ok",foreignKeys:"ok"}));
  return status.libraryId;
}

const control = fresh("空白库");
const sample = join(root,"合成 资料库");
if (input) {
  mkdirSync(sample);
  command("restore",control,"--backup",realpathSync(input),"--target",sample);
} else {
  seed(fresh("合成 资料库"));
}
const original = verify(sample);
const output = join(root,"fictional.mjbbackup");
const saved = command("backup",sample,"--out",output);
assert.equal(saved.credentials,"NOT_INCLUDED_CLI");
assert.equal(digest(readFileSync(output)),saved.backup.sha256);
const destination = join(root,"独立恢复");
mkdirSync(destination);
command("restore",control,"--backup",output,"--target",destination);
assert.notEqual(verify(destination),original);
assert.equal(verify(sample),original);
assert.equal(command("status",control).counts.resumes,0);
console.log("Verified isolated restore and original. Synthetic backup SHA-256",saved.backup.sha256);
