import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DependencyList, EffectCallback } from "react";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

type FetchCall = { url: string; method: string; body: string };

let calls: FetchCall[] = [];
let putResponse: () => Promise<Response> = async () => new Response("{}", { status: 200 });
let getPayload: unknown = {};

function installFetch() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : "" });
    if (method === "PUT") return putResponse();
    return new Response(JSON.stringify({ success: true, data: getPayload }), { status: 200 });
  }));
}

async function loadClient() {
  vi.resetModules();
  return import("./desktop-drafts-client");
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  putResponse = async () => new Response("{}", { status: 200 });
  getPayload = {};
  installFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mountProviders() {
  vi.resetModules();
  type Effect = { setup: EffectCallback; dependencies?: DependencyList; cleanup?: () => void };
  let committed: Effect[] = [];
  let rendered: Effect[] = [];
  let pathname = "/training-center";
  let searchParams = new URLSearchParams();
  let beforeClose!: (purpose: "quit" | "maintenance") => Promise<void>;
  let closeFinished!: () => void;
  const document = Object.assign(new EventTarget(), { body: { inert: false }, visibilityState: "visible" });
  const window = Object.assign(new EventTarget(), { mianjingbaoDesktop: {
    isDesktop: true,
    onBeforeClose: (listener: (purpose: "quit" | "maintenance") => Promise<void>, onFinished: () => void) => {
      beforeClose = listener;
      closeFinished = onFinished;
      return () => {};
    },
  } });
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  const client = await import("./desktop-drafts-client");
  // This project preserves JSX for Next.js; compile the real provider for this
  // Node-only lifecycle harness without changing the application's compiler.
  const ts = await import("typescript");
  const source = readFileSync(new URL("../components/providers.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {} as { Providers: (props: { children: null }) => unknown };
  const imports: Record<string, unknown> = {
    "react": {
      Suspense: Symbol("Suspense"),
      useEffect: (setup: EffectCallback, dependencies?: DependencyList) => { rendered.push({ setup, dependencies }); },
    },
    "react/jsx-runtime": Object.fromEntries(["jsx", "jsxs"].map((name) => [name,
      (type: unknown, props: unknown) => typeof type === "function" ? type(props) : null,
    ])),
    "next/navigation": { usePathname: () => pathname, useSearchParams: () => searchParams },
    "@/lib/desktop-bridge": { getDesktopBridge: () => window.mianjingbaoDesktop },
    "@/lib/desktop-drafts-client": client,
    "@/lib/analysis-drills-client": {
      ensureLegacyAnalysisDrillsMigrated: async () => [],
      flushAnalysisDrills: async () => {},
    },
    "@/hooks/use-network": { NetworkProvider: () => null },
    "@/components/layout/desktop-titlebar": { DesktopTitlebar: () => null },
  };
  runInNewContext(compiled, { exports, require: (name: string) => {
    if (!(name in imports)) throw new Error(`Unexpected provider import: ${name}`);
    return imports[name];
  }, document, window });
  const render = (nextLocation: string) => {
    const url = new URL(nextLocation, "http://127.0.0.1");
    pathname = url.pathname;
    searchParams = url.searchParams;
    rendered = [];
    exports.Providers({ children: null });
    const changed = rendered.map((effect, index) => {
      const previous = committed[index];
      return !previous || !effect.dependencies || effect.dependencies.some((value, key) => !Object.is(value, previous.dependencies?.[key]));
    });
    committed.forEach((effect, index) => { if (changed[index]) effect.cleanup?.(); });
    rendered.forEach((effect, index) => {
      effect.cleanup = changed[index] ? effect.setup() || undefined : committed[index].cleanup;
    });
    committed = rendered;
  };
  render(pathname);
  await client.flushDesktopDrafts();
  return {
    client, document, window, render,
    close: (purpose: "quit" | "maintenance" = "quit") => beforeClose(purpose),
    finishClose: () => closeFinished(),
    unmount: () => committed.forEach((effect) => effect.cleanup?.()),
  };
}

describe("shared desktop draft queue", () => {
  test("merges continuous typing to at most five writes per second and keeps the last input", async () => {
    const client = await loadClient();
    for (let index = 0; index < 100; index += 1) {
      void client.saveDesktopDraft({ resumeText: `连续输入 ${index}` });
      await vi.advanceTimersByTimeAsync(20);
    }
    await client.flushDesktopDrafts();
    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts.length).toBeLessThanOrEqual(11);
    expect(JSON.parse(puts.at(-1)!.body).resumeText).toBe("连续输入 99");
  });

  test("flushes the pending draft before a read", async () => {
    const client = await loadClient();
    getPayload = { resumeText: "读取前最后输入" };
    void client.saveDesktopDraft({ resumeText: "读取前最后输入" });
    const loaded = await client.loadDesktopDrafts();
    const putIndex = calls.findIndex((call) => call.method === "PUT");
    const getIndex = calls.findIndex((call) => call.method === "GET");
    expect(putIndex).toBeGreaterThan(-1);
    expect(putIndex).toBeLessThan(getIndex);
    expect(JSON.parse(calls[putIndex].body).resumeText).toBe("读取前最后输入");
    expect(loaded?.resumeText).toBe("读取前最后输入");
  });

  test("flushes immediately when the native window closes", async () => {
    const client = await loadClient();
    void client.saveDesktopDraft({ trainingAnswers: { task_1: "关闭前最后输入" } });
    await client.flushDesktopDrafts();
    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0].body).trainingAnswers).toEqual({ task_1: "关闭前最后输入" });
  });

  test("confirmed save resolves only after a successful write and rejects on failure", async () => {
    const client = await loadClient();
    putResponse = async () => new Response("{}", { status: 503 });
    await expect(client.saveDesktopDraftConfirmed({ resumeText: "未保存" })).rejects.toThrow("desktop_drafts_not_saved");
    putResponse = async () => new Response("{}", { status: 200 });
    await expect(client.saveDesktopDraftConfirmed({ resumeText: "已保存" })).resolves.toBeUndefined();
    expect(JSON.parse(calls.filter((call) => call.method === "PUT").at(-1)!.body).resumeText).toBe("已保存");
  });

  test("retains the last input after a failure and resends it on the next flush", async () => {
    const client = await loadClient();
    putResponse = async () => new Response("{}", { status: 503 });
    void client.saveDesktopDraft({ resumeText: "失败后仍保留" });
    await expect(client.flushDesktopDrafts()).rejects.toThrow("desktop_drafts_not_saved");
    putResponse = async () => new Response("{}", { status: 200 });
    await client.flushDesktopDrafts();
    const last = calls.filter((call) => call.method === "PUT").at(-1)!;
    expect(JSON.parse(last.body).resumeText).toBe("失败后仍保留");
  });

  test("sends a cleared draft as null instead of dropping the update", async () => {
    const client = await loadClient();
    void client.saveDesktopDraft({ trainingAnswers: { task_1: "旧回答" } });
    await client.flushDesktopDrafts();
    void client.saveDesktopDraft({ trainingAnswers: { task_1: null } });
    await client.flushDesktopDrafts();
    const puts = calls.filter((call) => call.method === "PUT");
    expect(JSON.parse(puts.at(-1)!.body).trainingAnswers).toEqual({ task_1: null });
  });

  test("merges different fields typed in the same window into one write", async () => {
    const client = await loadClient();
    void client.saveDesktopDraft({ resumeText: "简历草稿" });
    void client.saveDesktopDraft({ jd: { company: "虚构公司", content: "JD 草稿" } });
    await client.flushDesktopDrafts();
    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0].body)).toMatchObject({
      resumeText: "简历草稿",
      jd: { company: "虚构公司", content: "JD 草稿" },
    });
  });

  test("keeps an in-flight write ordering and appends newer input behind it", async () => {
    const client = await loadClient();
    let releaseFirst!: () => void;
    let released = false;
    putResponse = () => released
      ? Promise.resolve(new Response("{}", { status: 200 }))
      : new Promise<Response>((resolve) => {
          releaseFirst = () => {
            released = true;
            resolve(new Response("{}", { status: 200 }));
          };
        });
    void client.saveDesktopDraft({ resumeText: "第一段" });
    await vi.advanceTimersByTimeAsync(260);
    void client.saveDesktopDraft({ resumeText: "在途追加" });
    const flush = client.flushDesktopDrafts();
    await vi.advanceTimersByTimeAsync(0);
    releaseFirst();
    await flush;
    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(2);
    expect(JSON.parse(puts[0].body).resumeText).toBe("第一段");
    expect(JSON.parse(puts[1].body).resumeText).toBe("在途追加");
  });

  test("resends other fields from a rejected batch when the invalid field is corrected", async () => {
    const client = await loadClient();
    putResponse = async () => new Response("{}", { status: 400 });
    void client.saveDesktopDraft({ resumeText: "x".repeat(20_001), jd: { content: "仍需保存的 JD" } });
    await expect(client.flushDesktopDrafts()).rejects.toThrow("desktop_drafts_not_saved");
    putResponse = async () => new Response("{}", { status: 200 });
    void client.saveDesktopDraft({ resumeText: "已修正" });
    await client.flushDesktopDrafts();
    expect(JSON.parse(calls.filter((call) => call.method === "PUT").at(-1)!.body)).toMatchObject({
      resumeText: "已修正", jd: { content: "仍需保存的 JD" },
    });
  });

  test("drains input queued while an external flusher is saving before acknowledging close", async () => {
    const client = await loadClient();
    void client.saveDesktopDraft({ resumeText: "初始草稿" });
    const unregister = client.registerDesktopDraftFlusher(async () => {
      await Promise.resolve();
      void client.saveDesktopDraft({ resumeText: "报告保存期间的最后输入" });
    });
    await client.flushDesktopDrafts();
    unregister();
    expect(JSON.parse(calls.filter((call) => call.method === "PUT").at(-1)!.body).resumeText)
      .toBe("报告保存期间的最后输入");
    expect(vi.getTimerCount()).toBe(0);
  });

  test("attempts every external flusher even when drafts or another flusher fail", async () => {
    const client = await loadClient();
    let savedReport = false;
    client.registerDesktopDraftFlusher(async () => { throw new Error("document_not_saved"); });
    client.registerDesktopDraftFlusher(async () => { savedReport = true; });
    putResponse = async () => new Response("{}", { status: 503 });
    void client.saveDesktopDraft({ resumeText: "未保存草稿" });
    await expect(client.flushDesktopDrafts()).rejects.toThrow();
    expect(savedReport).toBe(true);
    expect(calls.some((call) => call.method === "PUT")).toBe(true);
  });

  test("shares external flusher execution between overlapping lifecycle flushes", async () => {
    const client = await loadClient();
    let release!: () => void;
    let saves = 0;
    const saved = new Promise<void>((resolve) => { release = resolve; });
    client.registerDesktopDraftFlusher(() => {
      saves += 1;
      return saved;
    });
    const first = client.flushDesktopDrafts();
    const second = client.flushDesktopDrafts();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await Promise.all([first, second]);
    expect(saves).toBe(1);
  });

  test("keeps a newer successful local write when an older read responds late", async () => {
    const client = await loadClient();
    let releaseRead!: () => void;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", body: String(init?.body ?? "") });
      if (init?.method === "PUT") return new Response("{}", { status: 200 });
      return new Promise<Response>((resolve) => {
        releaseRead = () => resolve(new Response(JSON.stringify({ success: true, data: {
          trainingAnswers: { task_1: "读取时的旧回答" },
        } }), { status: 200 }));
      });
    }));
    const loading = client.loadDesktopDrafts();
    await vi.advanceTimersByTimeAsync(0);
    void client.saveDesktopDraft({ trainingAnswers: { task_1: null, task_2: "读取期间新增" } });
    await client.flushDesktopDrafts();
    releaseRead();
    const loaded = await loading;
    expect(loaded?.trainingAnswers).toEqual({ task_2: "读取期间新增" });
  });

  test("keeps deletion ahead of a failed in-flight batch and ignores stale entry callbacks", async () => {
    const client = await loadClient();
    let releaseFirst!: () => void;
    let attempts = 0;
    putResponse = () => attempts++ === 0
      ? new Promise<Response>((resolve) => { releaseFirst = () => resolve(new Response("{}", { status: 503 })); })
      : Promise.resolve(new Response("{}", { status: 200 }));
    void client.saveDesktopDraft({ trainingAnswers: { task_1: "删除前旧回答", task_2: "独立草稿" } });
    await vi.advanceTimersByTimeAsync(0);
    const settleOldAnswer = client.captureDraftEntry("trainingAnswers", "task_1");
    void client.saveDesktopDraft({ trainingAnswers: { task_1: null } });
    settleOldAnswer("已过期的异步回答");
    const flush = client.flushDesktopDrafts();
    releaseFirst();
    await flush;
    expect(calls.filter((call) => call.method === "PUT").map((call) => JSON.parse(call.body).trainingAnswers))
      .toEqual([
        { task_1: "删除前旧回答", task_2: "独立草稿" },
        { task_1: null, task_2: "独立草稿" },
      ]);
  });
});

describe("desktop draft lifecycle", () => {
  test("invalidates previous task callbacks when only the route query changes", async () => {
    const app = await mountProviders();
    app.render("/training-center?taskId=task_1");
    await app.client.flushDesktopDrafts();
    void app.client.saveDesktopDraft({ trainingAnswers: { task_1: "任务切换前输入" } });
    const settlePreviousTask = app.client.captureDraftEntry("trainingAnswers", "task_1");
    app.render("/training-center?taskId=task_2");
    await app.client.flushDesktopDrafts();
    settlePreviousTask(null);
    await app.client.flushDesktopDrafts();
    expect(calls.filter((call) => call.method === "PUT").map((call) => JSON.parse(call.body).trainingAnswers))
      .toEqual([{ task_1: "任务切换前输入" }]);
    app.unmount();
  });

  test("invalidates callbacks from the previous route while flushing its last input", async () => {
    const app = await mountProviders();
    void app.client.saveDesktopDraft({ trainingAnswers: { task_1: "离开前输入" } });
    const settlePreviousPage = app.client.captureDraftEntry("trainingAnswers", "task_1");
    app.render("/resume");
    await app.client.flushDesktopDrafts();
    settlePreviousPage(null);
    await app.client.flushDesktopDrafts();
    expect(calls.filter((call) => call.method === "PUT").map((call) => JSON.parse(call.body).trainingAnswers))
      .toEqual([{ task_1: "离开前输入" }]);
    app.unmount();
  });

  test("flushes hidden and departing pages and ignores late departure callbacks", async () => {
    const app = await mountProviders();
    void app.client.saveDesktopDraft({ trainingAnswers: { task_1: "隐藏前输入" } });
    const settleWhileHidden = app.client.captureDraftEntry("trainingAnswers", "task_1");
    app.document.visibilityState = "hidden";
    app.document.dispatchEvent(new Event("visibilitychange"));
    await app.client.flushDesktopDrafts();
    settleWhileHidden("隐藏期间完成");
    const settleAfterDeparture = app.client.captureDraftEntry("trainingAnswers", "task_1");
    app.window.dispatchEvent(new Event("pagehide"));
    await app.client.flushDesktopDrafts();
    settleAfterDeparture(null);
    await app.client.flushDesktopDrafts();
    expect(calls.filter((call) => call.method === "PUT").map((call) => JSON.parse(call.body).trainingAnswers))
      .toEqual([{ task_1: "隐藏前输入" }, { task_1: "隐藏期间完成" }]);
    app.unmount();
    void app.client.saveDesktopDraft({ resumeText: "卸载后输入" });
    app.window.dispatchEvent(new Event("pagehide"));
    app.document.dispatchEvent(new Event("visibilitychange"));
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2);
    await app.client.flushDesktopDrafts();
  });

  test("locks input until native close completes and releases it after a failed save", async () => {
    const app = await mountProviders();
    let release!: () => void;
    const saved = new Promise<void>((resolve) => { release = resolve; });
    app.client.registerDesktopDraftFlusher(() => saved);
    void app.client.saveDesktopDraft({ resumeText: "关闭前输入" });
    let finished = false;
    const closing = app.close().then(() => { finished = true; });
    expect(app.document.body.inert).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(false);
    release();
    await closing;
    expect(app.document.body.inert).toBe(true);
    app.finishClose();
    expect(app.document.body.inert).toBe(false);
    putResponse = async () => new Response("{}", { status: 503 });
    void app.client.saveDesktopDraft({ resumeText: "失败时保留输入" });
    await expect(app.close()).rejects.toThrow("desktop_drafts_not_saved");
    app.finishClose();
    expect(app.document.body.inert).toBe(false);
    app.unmount();
  });

  test("prevents an old async callback from writing after native close was acknowledged", async () => {
    const app = await mountProviders();
    void app.client.saveDesktopDraft({ trainingAnswers: { task_1: "关闭时保留" } });
    const settleClosingPage = app.client.captureDraftEntry("trainingAnswers", "task_1");
    await app.close();
    settleClosingPage(null);
    await app.client.flushDesktopDrafts();
    expect(calls.filter((call) => call.method === "PUT").map((call) => JSON.parse(call.body).trainingAnswers))
      .toEqual([{ task_1: "关闭时保留" }]);
    app.finishClose();
    app.unmount();
  });

  test("blocks library maintenance until legacy personal drafts can be read and saved", async () => {
    const app = await mountProviders();
    const legacy = new Map([["mianjingbao_resume_text", "未迁移的旧简历"]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => legacy.get(key) ?? null,
      removeItem: (key: string) => legacy.delete(key),
    });
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") return new Response("{}", { status: 200 });
      return new Response("{}", { status: 503 });
    }));

    await expect(app.close("maintenance")).rejects.toThrow("desktop_drafts_read_failed");
    expect(legacy.get("mianjingbao_resume_text")).toBe("未迁移的旧简历");
    app.finishClose();
    await app.close();
    expect(legacy.get("mianjingbao_resume_text")).toBe("未迁移的旧简历");
    app.finishClose();

    installFetch();
    await app.close("maintenance");
    expect(calls.filter((call) => call.method === "PUT").map((call) => JSON.parse(call.body)))
      .toEqual([{ resumeText: "未迁移的旧简历", mode: "fill-missing" }]);
    expect(legacy.size).toBe(0);
    app.finishClose();
    app.unmount();
  });
});
