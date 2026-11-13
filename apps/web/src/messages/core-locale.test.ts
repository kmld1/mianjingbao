import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const MESSAGES_DIR = path.resolve(import.meta.dirname, ".");

function loadMessages(lang: string): Record<string, Record<string, unknown>> {
  return JSON.parse(fs.readFileSync(path.join(MESSAGES_DIR, `${lang}.json`), "utf8"));
}

const EXPECTED_COMMON_DICTS = {
  taskType: ["technical_explain", "project_deep_dive", "star_rewrite", "motivation_answer", "pressure_mock", "risk_fix", "next_round_preparation"],
  sourceType: ["analysis", "role_task", "mock_interview", "sprint", "interview_outcome", "failure_debrief", "skill_practice"],
  dimension: ["logic", "expression", "professionalism", "structure", "depth"],
  priority: ["high", "medium", "low"],
  status: ["pending", "doing", "completed", "skipped"],
  difficulty: ["easy", "medium", "hard"],
  mode: ["gentle", "pressure", "extreme"],
  scoreSource: ["ai", "self", "manual"],
  guidance: ["new", "activated", "trained", "returning", "highActive", "potential", "shared", "churned", "reactivated", "paid"],
} as const;

const CJK = /[一-鿿]/;

function collectStrings(obj: unknown, out: string[] = []): string[] {
  if (typeof obj === "string") {
    out.push(obj);
  } else if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const v of Object.values(obj as Record<string, unknown>)) collectStrings(v, out);
  } else if (Array.isArray(obj)) {
    for (const v of obj) collectStrings(v, out);
  }
  return out;
}

describe("core locale regression (English core UI)", () => {
  test("common dictionaries are complete for both locales", () => {
    for (const lang of ["zh-CN", "en"]) {
      const common = loadMessages(lang).common as Record<string, Record<string, unknown>>;
      for (const [dict, keys] of Object.entries(EXPECTED_COMMON_DICTS)) {
        const actual = Object.keys(common[dict] ?? {}).sort();
        expect(actual, `${lang} common.${dict}`).toEqual([...keys].sort());
      }
    }
  });

  test("english dictionary values contain no CJK characters (UI shows real English)", () => {
    const common = loadMessages("en").common;
    for (const dict of Object.keys(EXPECTED_COMMON_DICTS)) {
      const strings = collectStrings(common[dict]);
      for (const s of strings) {
        expect(s, `common.${dict} value: ${s}`).not.toMatch(CJK);
      }
    }
  });

  test("core page namespaces exist and are non-empty in both locales", () => {
    const required = ["header", "dashboard", "analysis", "trainingCenter", "mockInterview", "interviewReview", "growth", "history", "settings", "common"];
    for (const lang of ["zh-CN", "en"]) {
      const messages = loadMessages(lang);
      for (const ns of required) {
        expect(Object.keys(messages[ns] ?? {}).length, `${lang} namespace ${ns}`).toBeGreaterThan(0);
      }
    }
  });

  test("en core page namespaces contain no CJK in leaf values", () => {
    // 扫描核心 UI namespace 的叶子值：英文翻译不得残留中文（用户数据与 AI 内容不在 messages 中）
    const required = ["header", "dashboard", "trainingCenter", "mockInterview", "growth", "settings", "common"];
    const messages = loadMessages("en");
    const offenders: string[] = [];
    for (const ns of required) {
      const strings = collectStrings(messages[ns]);
      for (const s of strings) {
        if (CJK.test(s)) offenders.push(`${ns}: ${s.slice(0, 40)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
