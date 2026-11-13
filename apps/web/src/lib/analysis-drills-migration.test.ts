import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let store: Map<string, string>;
let bodies: Array<Record<string, unknown>> = [];
let failAnswer: string | null = null;

function installBrowser() {
  store = new Map();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  };
  const window = Object.assign(new EventTarget(), { mianjingbaoDesktop: { isDesktop: true }, localStorage });
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", localStorage);
}

async function loadClient() {
  vi.resetModules();
  return import("./analysis-drills-client");
}

const legacy = (id: string, analysisId: string, drillType: string, answer: string) => ({
  id,
  analysisId,
  drillType,
  createdAt: "2026-11-12T00:00:00.000Z",
  userAnswer: answer,
  score: 80,
  feedback: "反馈",
});

beforeEach(() => {
  bodies = [];
  failAnswer = null;
  installBrowser();
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    if (body.userAnswer === failAnswer) return new Response("{}", { status: 503 });
    return new Response(JSON.stringify({ success: true, data: { results: [body] } }), { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("legacy analysis drill migration", () => {
  test("removes each cached record only after the library accepted it", async () => {
    store.set("mianjingbao_drill_results", JSON.stringify([
      legacy("analysis-1-drill-0-1", "analysis-1", "star", "已保存"),
      legacy("analysis-1-drill-1-1", "analysis-1", "knowledge", "保存失败"),
    ]));
    failAnswer = "保存失败";

    const client = await loadClient();
    await client.migrateLegacyAnalysisDrills();

    expect(bodies).toHaveLength(2);
    expect(bodies.every((body) => body.mode === "fill-missing")).toBe(true);
    expect(bodies[0]).toMatchObject({ analysisId: "analysis-1", drillIndex: 0, userAnswer: "已保存" });
    const remaining = JSON.parse(store.get("mianjingbao_drill_results")!);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].userAnswer).toBe("保存失败");
  });

  test("flush keeps the cache when legacy migration cannot reach the library", async () => {
    store.set("mianjingbao_drill_results", JSON.stringify([
      legacy("analysis-flush-drill-0-1", "analysis-flush", "star", "未迁移"),
    ]));
    failAnswer = "未迁移";

    const client = await loadClient();
    await expect(client.flushAnalysisDrills()).rejects.toThrow("analysis_drills_not_migrated");
    expect(JSON.parse(store.get("mianjingbao_drill_results")!)).toHaveLength(1);
  });

  test("flush clears the cache only after legacy migration succeeds", async () => {
    store.set("mianjingbao_drill_results", JSON.stringify([
      legacy("analysis-flush-drill-0-1", "analysis-flush", "star", "已迁移"),
    ]));

    const client = await loadClient();
    await expect(client.flushAnalysisDrills()).resolves.toBeUndefined();
    expect(JSON.parse(store.get("mianjingbao_drill_results")!)).toEqual([]);
  });

  test("maps an unindexed legacy result to its drill type before removing it", async () => {
    store.set("mianjingbao_drill_results", JSON.stringify([
      { ...legacy("legacy-answer", "analysis-2", "knowledge", "未编号回答"), drillIndex: undefined },
    ]));

    const client = await loadClient();
    await client.migrateLegacyAnalysisDrillsFor("analysis-2", [
      { type: "star", title: "STAR", targetWeakness: "", prompt: "", evaluationCriteria: "" },
      { type: "knowledge", title: "知识", targetWeakness: "", prompt: "", evaluationCriteria: "" },
    ]);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ drillIndex: 1, userAnswer: "未编号回答", mode: "fill-missing" });
    expect(JSON.parse(store.get("mianjingbao_drill_results")!)).toEqual([]);
  });
});