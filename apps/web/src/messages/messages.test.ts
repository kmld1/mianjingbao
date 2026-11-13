import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const MESSAGES_DIR = path.resolve(import.meta.dirname, ".");
const LANGS = ["zh-CN", "en"];

function loadMessages(lang: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(MESSAGES_DIR, `${lang}.json`), "utf8"));
}

function flatKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      keys.push(...flatKeys(value as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys;
}

describe("i18n message validity", () => {
  test("no message object uses dotted keys as literal keys (next-intl INVALID_KEY)", () => {
    for (const lang of LANGS) {
      const messages = loadMessages(lang);
      // 任何层级的 key 含 "." 都是非法（嵌套必须用对象表达）
      const offenders: string[] = [];
      const walk = (obj: Record<string, unknown>, prefix: string) => {
        for (const [key, value] of Object.entries(obj)) {
          if (key.includes(".")) offenders.push(`${prefix}${key}`);
          if (value && typeof value === "object" && !Array.isArray(value)) {
            walk(value as Record<string, unknown>, `${prefix}${key}.`);
          }
        }
      };
      walk(messages, "");
      expect(offenders, `${lang} 非法点号 keys`).toEqual([]);
    }
  });

  test("core header navigation keys exist in both languages", () => {
    const zh = loadMessages("zh-CN");
    const en = loadMessages("en");
    const required = [
      "header.workbench",
      "header.rolePreparation",
      "header.trainingCenter",
      "header.growth",
      "header.history",
      "header.settings",
      "mockInterview.title",
      "dashboard.level.strong",
      "dashboard.level.ready",
      "dashboard.level.developing",
      "dashboard.level.weak",
    ];
    for (const key of required) {
      expect(flatKeys(zh), `zh-CN 缺失 ${key}`).toContain(key);
      expect(flatKeys(en), `en 缺失 ${key}`).toContain(key);
    }
  });

  test("privacy disclosures name cloud scope, LAN/speech destinations, and archive contents", () => {
    const zh = loadMessages("zh-CN") as Record<string, Record<string, string>>;
    const en = loadMessages("en") as Record<string, Record<string, string>>;
    expect(zh.settings.cloudConsentBody).toContain("完整简历");
    expect(zh.settings.cloudConsentBody).toContain("JD");
    expect(zh.settings.privacyBoundary).toContain("局域网");
    expect(zh.settings.privacyBoundary).toContain("语音");
    expect(zh.privacy.s7Content).toContain("不包含 secrets.key");
    expect(zh.library.archiveHint).toContain("data.removed-");
    expect(zh.library.archiveHint).toContain("secrets.key");
    expect(zh.library.archiveHint).toContain("backups/");

    expect(en.settings.cloudConsentBody).toContain("full resume");
    expect(en.settings.cloudConsentBody).toContain("JD");
    expect(en.settings.privacyBoundary).toContain("LAN");
    expect(en.settings.privacyBoundary).toContain("speech");
    expect(en.privacy.s7Content).toContain("not secrets.key");
    expect(en.library.archiveHint).toContain("data.removed-");
    expect(en.library.archiveHint).toContain("secrets.key");
    expect(en.library.archiveHint).toContain("backups/");
  });

  test("zh and en share the same structure for core namespaces", () => {
    const zh = loadMessages("zh-CN");
    const en = loadMessages("en");
    for (const ns of ["header", "dashboard", "settings"]) {
      const zhNs = flatKeys((zh[ns] ?? {}) as Record<string, unknown>, `${ns}.`);
      const enNs = flatKeys((en[ns] ?? {}) as Record<string, unknown>, `${ns}.`);
      expect(zhNs.sort(), `${ns} key parity`).toEqual(enNs.sort());
    }
  });
});
