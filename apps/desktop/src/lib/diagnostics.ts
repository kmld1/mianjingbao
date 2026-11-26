/**
 * 高级诊断的复制内容构造（SET-A-02）。
 *
 * 采用**字段白名单**：只输出下列固定字段，因此不可能带出 API Key、令牌、
 * 简历/JD 正文、回答内容或完整绝对路径。屏幕展示与对外导出使用不同策略：
 * 屏幕可以显示应用设置目录，复制内容不含任何路径。
 */

export interface DiagnosticsInput {
  appVersion: string;
  contractVersion: string;
  platform: string;
  arch: string;
  healthStatus: string;
  checkedAt: string;
}

const SENSITIVE_KEY = /(api[-_ ]?key|token|secret|password|authorization|bearer|cookie)/i;
const ABSOLUTE_PATH = /(?:[A-Za-z]:\\|\/Users\/|\/home\/)[^\s]+/g;

/** 对任意一行做兜底脱敏：敏感键整行丢弃，绝对路径替换为占位符。 */
export function sanitizeDiagnosticsLines(lines: string[]): string[] {
  return lines
    .filter((line) => {
      const key = line.split("=")[0] ?? "";
      return !SENSITIVE_KEY.test(key);
    })
    .map((line) => line.replace(ABSOLUTE_PATH, "<path>"));
}

export function buildDiagnosticsText(input: DiagnosticsInput): string {
  const lines = [
    `app=MianJingBao`,
    `version=${input.appVersion}`,
    `contract=${input.contractVersion}`,
    `platform=${input.platform}`,
    `arch=${input.arch}`,
    `service=${input.healthStatus}`,
    `checkedAt=${input.checkedAt}`,
  ];
  return sanitizeDiagnosticsLines(lines).join("\n");
}