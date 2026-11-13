import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let store: Map<string, string>;

function installBrowser({ desktop }: { desktop: boolean }) {
  store = new Map();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  };
  const window = Object.assign(new EventTarget(), {
    mianjingbaoDesktop: desktop ? { isDesktop: true } : undefined,
    localStorage,
  });
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", localStorage);
}

async function loadStorage() {
  vi.resetModules();
  return import("./storage");
}

const analysis = {
  id: "analysis-1",
  createdAt: "2026-11-12T00:00:00.000Z",
  jobType: "tech",
  overallScore: 80,
  summary: "summary",
  strengths: ["s"],
  weaknesses: ["w"],
  transcript: "完整简历正文",
};

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("local analysis cache", () => {
  test("does not persist the resume transcript in the desktop runtime", async () => {
    installBrowser({ desktop: true });
    const storage = await loadStorage();

    storage.saveAnalysis(analysis);

    const saved = JSON.parse(store.get("mianjingbao_analyses")!)[0];
    expect(saved.transcript).toBe("");
    expect(saved.summary).toBe("summary");
  });

  test("keeps the transcript in browser-only development", async () => {
    installBrowser({ desktop: false });
    const storage = await loadStorage();

    storage.saveAnalysis(analysis);

    expect(JSON.parse(store.get("mianjingbao_analyses")!)[0].transcript).toBe("完整简历正文");
  });

  test("does not persist drill answer text in the desktop runtime", async () => {
    installBrowser({ desktop: true });
    const storage = await loadStorage();

    storage.saveDrillResult({
      id: "drill-1",
      drillType: "star",
      analysisId: "analysis-1",
      createdAt: "2026-11-12T00:00:00.000Z",
      userAnswer: "我的专项练习回答",
      score: 80,
      feedback: "feedback",
    });

    const saved = JSON.parse(store.get("mianjingbao_drill_results")!)[0];
    expect(saved.userAnswer).toBe("");
    expect(saved.feedback).toBe("feedback");
  });
});