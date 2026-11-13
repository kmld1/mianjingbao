import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type FetchCall = { url: string; method: string; body: string };

let calls: FetchCall[] = [];
let putResponse: () => Promise<Response> = async () => new Response("{}", { status: 200 });
let getResponse: () => Promise<Response> = async () => new Response(JSON.stringify({ success: true, data: getPayload }), { status: 200 });
let getPayload: unknown = {};
let store: Map<string, string>;

function installFetch() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : "" });
    if (method === "PUT") return putResponse();
    return getResponse();
  }));
}

function installBrowser({ desktop = true, failKeys = new Set<string>() }: { desktop?: boolean; failKeys?: Set<string> } = {}) {
  store = new Map();
  const localStorage = {
    getItem: (key: string) => {
      if (failKeys.has(key)) throw new Error("storage read failed");
      return store.get(key) ?? null;
    },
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

async function loadClient() {
  vi.resetModules();
  return import("./desktop-drafts-client");
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  putResponse = async () => new Response("{}", { status: 200 });
  getResponse = async () => new Response(JSON.stringify({ success: true, data: getPayload }), { status: 200 });
  getPayload = {};
  installFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("desktop legacy personal draft migration", () => {
  test("writes legacy resume and JD text to SQLite before removing the browser cache", async () => {
    installBrowser();
    store.set("mianjingbao_resume_text", "旧简历正文");
    store.set("mianjingbao_resume_id", "resume-1");
    store.set("mianjingbao_jd_content", JSON.stringify({ company: "虚构公司", content: "旧 JD 正文" }));
    store.set("mianjingbao_jd_id", "jd-1");

    const client = await loadClient();
    await client.ensureLegacyPersonalDraftsMigrated();

    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0].body)).toMatchObject({
      mode: "fill-missing",
      resumeText: "旧简历正文",
      resumeId: "resume-1",
      jd: { company: "虚构公司", content: "旧 JD 正文" },
      jdId: "jd-1",
    });
    expect(store.has("mianjingbao_resume_text")).toBe(false);
    expect(store.has("mianjingbao_resume_id")).toBe(false);
    expect(store.has("mianjingbao_jd_content")).toBe(false);
    expect(store.has("mianjingbao_jd_id")).toBe(false);
  });

  test("keeps the browser cache when the draft queue cannot persist the migration", async () => {
    installBrowser();
    store.set("mianjingbao_resume_text", "尚未落库的简历");
    putResponse = async () => new Response("{}", { status: 503 });

    const client = await loadClient();
    await expect(client.ensureLegacyPersonalDraftsMigrated()).rejects.toThrow();

    expect(store.get("mianjingbao_resume_text")).toBe("尚未落库的简历");
    expect(calls.filter((call) => call.method === "PUT").length).toBeGreaterThan(0);
  });

  test("keeps the SQLite draft authoritative and only fills fields it does not have", async () => {
    installBrowser();
    getPayload = { resumeText: "数据库中的简历", jd: { company: "数据库公司" } };
    store.set("mianjingbao_resume_text", "旧缓存简历");
    store.set("mianjingbao_jd_content", JSON.stringify({ company: "旧缓存公司", content: "补充的 JD 正文" }));

    const client = await loadClient();
    await client.ensureLegacyPersonalDraftsMigrated();

    const puts = calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    const body = JSON.parse(puts[0].body);
    expect(body.mode).toBe("fill-missing");
    expect(body.resumeText).toBeUndefined();
    expect(body.jd).toEqual({ content: "补充的 JD 正文" });
    expect(store.has("mianjingbao_resume_text")).toBe(false);
    expect(store.has("mianjingbao_jd_content")).toBe(false);
  });

  test("does not fill fields the user explicitly cleared in SQLite", async () => {
    installBrowser();
    getPayload = { resumeText: "", resumeId: "", jd: { company: "", content: "" }, jdId: "" };
    store.set("mianjingbao_resume_text", "旧缓存简历");
    store.set("mianjingbao_resume_id", "resume-old");
    store.set("mianjingbao_jd_content", JSON.stringify({ company: "旧公司", content: "旧 JD" }));
    store.set("mianjingbao_jd_id", "jd-old");

    const client = await loadClient();
    await client.ensureLegacyPersonalDraftsMigrated();

    expect(calls.filter((call) => call.method === "PUT")).toEqual([]);
    expect(store.has("mianjingbao_resume_text")).toBe(false);
    expect(store.has("mianjingbao_resume_id")).toBe(false);
    expect(store.has("mianjingbao_jd_content")).toBe(false);
    expect(store.has("mianjingbao_jd_id")).toBe(false);
  });

  test("keeps the cache when the current draft cannot be read", async () => {
    installBrowser();
    store.set("mianjingbao_resume_text", "读取失败时不能覆盖");
    getResponse = async () => new Response("{}", { status: 503 });

    const client = await loadClient();
    await expect(client.ensureLegacyPersonalDraftsMigrated()).rejects.toThrow("desktop_drafts_read_failed");

    expect(store.get("mianjingbao_resume_text")).toBe("读取失败时不能覆盖");
    expect(calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  test("keeps the cache when browser storage cannot be read", async () => {
    installBrowser({ failKeys: new Set(["mianjingbao_resume_text"]) });
    store.set("mianjingbao_resume_text", "storage 读取失败");

    const client = await loadClient();
    await expect(client.ensureLegacyPersonalDraftsMigrated()).rejects.toThrow("legacy_draft_read_failed");

    expect(store.get("mianjingbao_resume_text")).toBe("storage 读取失败");
    expect(calls).toEqual([]);
  });

  test("clears the resume transcript but leaves drill answers for library migration", async () => {
    installBrowser();
    store.set("mianjingbao_analyses", JSON.stringify([{ id: "analysis-1", transcript: "完整简历正文" }]));
    store.set("mianjingbao_drill_results", JSON.stringify([{ id: "drill-1", userAnswer: "我的专项练习回答" }]));

    const client = await loadClient();
    await client.ensureLegacyPersonalDraftsMigrated();

    expect(JSON.parse(store.get("mianjingbao_analyses")!)[0].transcript).toBe("");
    expect(JSON.parse(store.get("mianjingbao_drill_results")!)[0].userAnswer).toBe("我的专项练习回答");
  });

  test("leaves browser-only development storage untouched", async () => {
    installBrowser({ desktop: false });
    store.set("mianjingbao_resume_text", "浏览器模式草稿");

    const client = await loadClient();
    await client.ensureLegacyPersonalDraftsMigrated();

    expect(calls).toEqual([]);
    expect(store.get("mianjingbao_resume_text")).toBe("浏览器模式草稿");
  });
});