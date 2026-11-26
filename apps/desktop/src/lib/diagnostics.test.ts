import { describe, expect, it } from "vitest";
import { buildDiagnosticsText, sanitizeDiagnosticsLines } from "./diagnostics";

const input = {
  appVersion: "0.1.0",
  contractVersion: "mjb-next/1",
  platform: "windows",
  arch: "x86_64",
  healthStatus: "ok",
  checkedAt: "2026-11-19T01:00:00Z",
};

describe("diagnostics copy (SET-A-02)", () => {
  it("只输出白名单字段，不含绝对路径", () => {
    const text = buildDiagnosticsText(input);
    expect(text).toContain("version=0.1.0");
    expect(text).toContain("contract=mjb-next/1");
    expect(text).toContain("platform=windows");
    expect(text).not.toMatch(/[A-Za-z]:\\/);
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("/home/");
  });

  it("默认不含应用设置目录或资料库路径", () => {
    const text = buildDiagnosticsText(input);
    expect(text.toLowerCase()).not.toContain("appdata");
    expect(text.toLowerCase()).not.toContain("library");
  });

  it("兜底脱敏丢弃敏感键行", () => {
    const lines = sanitizeDiagnosticsLines([
      "version=0.1.0",
      "apiKey=sk-secret",
      "token=abc",
      "password=hunter2",
      "authorization=Bearer x",
    ]);
    expect(lines).toEqual(["version=0.1.0"]);
  });

  it("兜底脱敏把绝对路径替换为占位符", () => {
    const lines = sanitizeDiagnosticsLines([
      "settings=C:\\Users\\someone\\AppData\\Roaming\\mianjingbao",
      "mac=/Users/someone/Library/Application Support/mjb",
    ]);
    expect(lines[0]).not.toContain("C:\\");
    expect(lines[0]).toContain("<path>");
    expect(lines[1]).not.toContain("/Users/");
  });

  it("空输入也能生成稳定文本", () => {
    const text = buildDiagnosticsText({
      appVersion: "unknown",
      contractVersion: "unknown",
      platform: "unknown",
      arch: "unknown",
      healthStatus: "unknown",
      checkedAt: "unknown",
    });
    expect(text.split("\n")).toHaveLength(7);
  });
});