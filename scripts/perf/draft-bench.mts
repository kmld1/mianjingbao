/**
 * 共享草稿写入队列基线：模拟连续输入，统计 PUT 次数、最后输入与关闭排空。
 * 运行：npx tsx --tsconfig apps/web/tsconfig.json scripts/perf/draft-bench.mts
 */
type FetchCall = { url: string; method: string; body: string; at: number };

const calls: FetchCall[] = [];
let putResponse: () => Promise<Response> = async () => new Response("{}", { status: 200 });
let getPayload: Record<string, unknown> = {};
let lastPut: Record<string, unknown> = {};

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? init.body : "";
  calls.push({ url, method, body, at: performance.now() });
  if (method === "PUT") {
    lastPut = { ...lastPut, ...(JSON.parse(body) as Record<string, unknown>) };
    return putResponse();
  }
  return new Response(JSON.stringify({ success: true, data: { ...getPayload, ...lastPut } }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const client = await import("../../apps/web/src/lib/desktop-drafts-client.ts");

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function putCalls() {
  return calls.filter((call) => call.method === "PUT");
}

const report: Record<string, unknown> = {};

// 1. 2 秒内 100 次连续输入（50 次/秒）。
calls.length = 0;
const typingStarted = performance.now();
for (let index = 0; index < 100; index += 1) {
  void client.saveDesktopDraft({ resumeText: `连续输入 ${index}` });
  await sleep(20);
}
await client.flushDesktopDrafts();
const typingElapsed = performance.now() - typingStarted;
const typingPuts = putCalls();
report.typing = {
  inputs: 100,
  durationMs: Number(typingElapsed.toFixed(1)),
  writes: typingPuts.length,
  writesPerSecond: Number((typingPuts.length / (typingElapsed / 1000)).toFixed(2)),
  lastBody: typingPuts.at(-1) ? JSON.parse(typingPuts.at(-1)!.body) : null,
};

// 2. 在途请求期间继续输入：旧响应不能覆盖，最后输入必须随下一批写入。
calls.length = 0;
let releaseFirst!: () => void;
putResponse = () => new Promise<Response>((resolve) => { releaseFirst = () => resolve(new Response("{}", { status: 200 })); });
void client.saveDesktopDraft({ resumeText: "第一段" });
await sleep(280);
for (let index = 0; index < 10; index += 1) {
  void client.saveDesktopDraft({ resumeText: `在途追加 ${index}` });
  await sleep(10);
}
releaseFirst();
putResponse = async () => new Response("{}", { status: 200 });
await client.flushDesktopDrafts();
const inFlightPuts = putCalls();
report.inFlight = {
  writes: inFlightPuts.length,
  lastBody: inFlightPuts.at(-1) ? JSON.parse(inFlightPuts.at(-1)!.body) : null,
};

// 3. 失败保留草稿，下一次 flush 重试成功。
calls.length = 0;
putResponse = async () => new Response("{}", { status: 503 });
void client.saveDesktopDraft({ trainingAnswers: { perf_task_00001: "失败后仍要保留" } });
let failedFlush = "";
try { await client.flushDesktopDrafts(); } catch (error) { failedFlush = error instanceof Error ? error.message : String(error); }
putResponse = async () => new Response("{}", { status: 200 });
await client.flushDesktopDrafts();
report.retry = {
  firstFlushError: failedFlush,
  writes: putCalls().length,
  lastBody: putCalls().at(-1) ? JSON.parse(putCalls().at(-1)!.body) : null,
};

// 4. 清空草稿（null）也要落盘。
calls.length = 0;
void client.saveDesktopDraft({ trainingAnswers: { perf_task_00001: null } });
await client.flushDesktopDrafts();
report.clear = {
  writes: putCalls().length,
  lastBody: putCalls().at(-1) ? JSON.parse(putCalls().at(-1)!.body) : null,
};

// 5. 读取前强制排空：load 返回包含最后一次输入。
calls.length = 0;
getPayload = { resumeText: "服务器旧值" };
void client.saveDesktopDraft({ resumeText: "读取前最后输入" });
await sleep(10);
const loaded = await client.loadDesktopDrafts();
report.readBeforeFlush = {
  puts: putCalls().length,
  loadedResumeText: loaded?.resumeText ?? null,
};

console.log(JSON.stringify(report, null, 2));