/** A null counter was not reported by the model service. */
export interface ChatUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export type UsageStatus = "complete" | "partial" | "unavailable";

export interface UsageSummary {
  /** Null or the sum of reported counters. Partial sums are lower bounds. */
  usage: ChatUsage | null;
  usageStatus: UsageStatus;
  requestCount: number;
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function normalizeChatUsage(input: unknown, output: unknown, total?: unknown): ChatUsage | null {
  const promptTokens = tokenCount(input);
  const completionTokens = tokenCount(output);
  const totalTokens = tokenCount(total) ?? (
    promptTokens !== null && completionTokens !== null ? tokenCount(promptTokens + completionTokens) : null
  );
  return promptTokens === null && completionTokens === null && totalTokens === null
    ? null
    : { promptTokens, completionTokens, totalTokens };
}

export function summarizeUsage(samples: readonly (ChatUsage | null)[]): UsageSummary {
  const usage: ChatUsage = { promptTokens: null, completionTokens: null, totalTokens: null };
  const keys = ["promptTokens", "completionTokens", "totalTokens"] as const;
  let complete = samples.length > 0;
  let available = false;
  for (const sample of samples) {
    for (const key of keys) {
      const count = sample?.[key];
      if (count == null) {
        complete = false;
      } else {
        available = true;
        usage[key] = (usage[key] ?? 0) + count;
      }
    }
  }
  return {
    usage: available ? usage : null,
    usageStatus: complete ? "complete" : available ? "partial" : "unavailable",
    requestCount: samples.length,
  };
}
