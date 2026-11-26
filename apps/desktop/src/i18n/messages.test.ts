import { describe, expect, it } from "vitest";
import { APP_ERROR_CODES } from "@mianjingbao/contracts";
import zhCN from "./messages/zh-CN.json";
import en from "./messages/en.json";
import { localizedErrorFor } from "./index";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function keyPaths(value: Json, prefix = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return child && typeof child === "object" && !Array.isArray(child)
      ? keyPaths(child as Json, path)
      : [path];
  });
}

function valueAt(messages: Json, path: string): string | undefined {
  const value = path.split(".").reduce<Json | undefined>((acc, key) => {
    if (acc && typeof acc === "object" && !Array.isArray(acc)) {
      return (acc as Record<string, Json>)[key];
    }
    return undefined;
  }, messages);
  return typeof value === "string" ? value : undefined;
}

const UI_SOURCES = import.meta.glob(["../pages/**/*.{ts,tsx}", "../components/**/*.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}

const CJK = /[一-鿿]/;

describe("i18n messages", () => {
  it("中英文词条集合完全一致且没有空值", () => {
    const zhKeys = keyPaths(zhCN as Json).sort();
    const enKeys = keyPaths(en as Json).sort();
    expect(enKeys).toEqual(zhKeys);
    for (const key of zhKeys) {
      expect(valueAt(zhCN as Json, key), `zh-CN ${key}`).toBeTruthy();
      expect(valueAt(en as Json, key), `en ${key}`).toBeTruthy();
    }
  });

  it("全部稳定错误码都有双语映射", () => {
    for (const code of APP_ERROR_CODES) {
      expect(valueAt(zhCN as Json, `errors.code.${code}`), `zh-CN ${code}`).toBeTruthy();
      expect(valueAt(en as Json, `errors.code.${code}`), `en ${code}`).toBeTruthy();
    }
  });

  it("错误消息按当前语言映射，未知代码保留后端消息", () => {
    const backendError = { code: "AI_TIMEOUT", message: "模型超时" };
    const english = localizedErrorFor("en", backendError, "fallback");
    const chinese = localizedErrorFor("zh-CN", backendError, "fallback");
    expect(english).toBe(valueAt(en as Json, "errors.code.AI_TIMEOUT"));
    expect(chinese).toBe(valueAt(zhCN as Json, "errors.code.AI_TIMEOUT"));
    expect(english).not.toContain("模型");
    expect(localizedErrorFor("en", { code: "UNKNOWN_X", message: "后端消息" }, "f")).toBe(
      "后端消息",
    );
    expect(localizedErrorFor("en", null, "fallback")).toBe("fallback");
  });

  it("页面与共享组件不再硬编码中文文案", () => {
    const offenders: string[] = [];
    for (const [file, raw] of Object.entries(UI_SOURCES)) {
      if (/\.test\./.test(file)) continue;
      // report-view 需要同时识别中英文报告的“正式总分”标签，属于解析器而非 UI 文案。
      if (file.endsWith("report-view.tsx")) continue;
      stripComments(raw)
        .split("\n")
        .forEach((line, index) => {
          if (CJK.test(line)) {
            offenders.push(`${file}:${index + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});