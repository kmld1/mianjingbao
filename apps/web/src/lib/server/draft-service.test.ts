import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "./test-helpers";

let prisma: PrismaClient;
let drafts: typeof import("./draft-service");

beforeAll(async () => {
  const url = createTempDbUrl("drafts");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  drafts = await import("./draft-service");
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
});

describe("desktop draft service", () => {
  test("round-trips resume and jd drafts", async () => {
    await drafts.mergeDrafts("u1", {
      resumeText: "前端工程师简历",
      resumeId: "resume_1",
      jd: { company: "星海科技", position: "前端工程师", content: "负责 Web 前端" },
      jdId: "jd_1",
    });

    const loaded = await drafts.getDrafts("u1");
    expect(loaded.resumeText).toBe("前端工程师简历");
    expect(loaded.resumeId).toBe("resume_1");
    expect(loaded.jd).toMatchObject({ company: "星海科技", content: "负责 Web 前端" });
    expect(loaded.jdId).toBe("jd_1");
  });

  test("merge preserves fields not present in the patch", async () => {
    await drafts.mergeDrafts("u2", { resumeText: "a", mockInterview: { sessionId: "s1" } });
    await drafts.mergeDrafts("u2", { resumeText: "b" });
    const loaded = await drafts.getDrafts("u2");
    expect(loaded.resumeText).toBe("b");
    expect(loaded.mockInterview?.sessionId).toBe("s1");
  });

  test("keeps both concurrent updates on a previously empty draft", async () => {
    await Promise.all([
      drafts.mergeDrafts("concurrent", { resumeText: "resume" }),
      drafts.mergeDrafts("concurrent", { jd: { content: "job" } }),
    ]);

    expect(await drafts.getDrafts("concurrent")).toMatchObject({
      resumeText: "resume",
      jd: { content: "job" },
    });
  });

  test("legacy fill-missing keeps explicit clears and newer edits", async () => {
    await drafts.mergeDrafts("legacy-fill", {
      resumeText: "新简历",
      resumeId: "",
      jd: { company: "新公司", content: "新 JD" },
      jdId: "",
    });
    await drafts.mergeDrafts("legacy-fill", {
      resumeText: "旧简历",
      resumeId: "resume-old",
      jd: { company: "旧公司", content: "旧 JD", position: "旧职位" },
      jdId: "jd-old",
    }, { onlyIfMissing: true });

    expect(await drafts.getDrafts("legacy-fill")).toMatchObject({
      resumeText: "新简历",
      resumeId: "",
      jd: { company: "新公司", content: "新 JD", position: "旧职位" },
      jdId: "",
    });
  });

  test("legacy fill-missing fills only truly absent fields", async () => {
    await drafts.mergeDrafts("legacy-missing", { resumeText: "旧简历", resumeId: "resume-old" }, { onlyIfMissing: true });
    expect(await drafts.getDrafts("legacy-missing")).toMatchObject({
      resumeText: "旧简历",
      resumeId: "resume-old",
    });

    await drafts.mergeDrafts("legacy-missing", {
      resumeText: "旧简历",
      resumeId: "resume-old",
      jd: { content: "旧 JD" },
      jdId: "jd-old",
    }, { onlyIfMissing: true });
    expect(await drafts.getDrafts("legacy-missing")).toMatchObject({
      resumeText: "旧简历",
      resumeId: "resume-old",
      jd: { content: "旧 JD" },
      jdId: "jd-old",
    });
  });

  test("legacy fill-missing does not attach an old ID after the body was edited", async () => {
    await drafts.mergeDrafts("legacy-race", { resumeText: "新简历" });
    await drafts.mergeDrafts("legacy-race", {
      resumeText: "旧简历",
      resumeId: "resume-old",
      jd: { content: "旧 JD" },
      jdId: "jd-old",
    }, { onlyIfMissing: true });

    const loaded = await drafts.getDrafts("legacy-race");
    expect(loaded.resumeText).toBe("新简历");
    expect(loaded.resumeId).toBeUndefined();
    expect(loaded.jd?.content).toBe("旧 JD");
  });

  test("attaches a resume ID only while the submitted text still matches", async () => {
    await drafts.mergeDrafts("attach-resume", { resumeText: "第一版简历" });
    expect((await drafts.attachResumeId("attach-resume", "resume-1", "第一版简历")).attached).toBe(true);
    expect((await drafts.getDrafts("attach-resume")).resumeId).toBe("resume-1");

    await drafts.mergeDrafts("attach-resume", { resumeText: "第二版简历" });
    expect((await drafts.attachResumeId("attach-resume", "resume-old", "第一版简历")).attached).toBe(false);
    expect((await drafts.getDrafts("attach-resume")).resumeId).toBe("resume-1");
  });

test("attaches a JD ID by content and never overwrites a newer ID", async () => {
    await drafts.mergeDrafts("attach-jd", { jd: { content: "第一版 JD" } });
    expect((await drafts.attachJdId("attach-jd", "jd-1", "第一版 JD")).attached).toBe(true);
    expect((await drafts.attachJdId("attach-jd", "jd-2", "第一版 JD")).attached).toBe(false);
    expect((await drafts.getDrafts("attach-jd")).jdId).toBe("jd-1");

    await drafts.mergeDrafts("attach-jd", { jd: { content: "第二版 JD" } });
    expect((await drafts.attachJdId("attach-jd", "jd-old", "第一版 JD")).attached).toBe(false);
  });

test("saves and clears individual answer drafts without affecting other tasks or cases", async () => {
    await drafts.mergeDrafts("answers", {
      trainingAnswers: { t1: "first answer", t2: "second answer" },
      mockInterviews: {
        "case:a": { sessionId: "s1", answer: "case a draft", round: 0 },
        "case:b": { sessionId: "s2", answer: "case b draft", round: 1 },
      },
    });
    await drafts.mergeDrafts("answers", {
      trainingAnswers: { t1: null },
      mockInterviews: { "case:a": null },
    });

    expect(await drafts.getDrafts("answers")).toMatchObject({
      trainingAnswers: { t2: "second answer" },
      mockInterviews: { "case:b": { sessionId: "s2", answer: "case b draft", round: 1 } },
    });
    const loaded = await drafts.getDrafts("answers");
    expect(loaded.trainingAnswers).not.toHaveProperty("t1");
    expect(loaded.mockInterviews).not.toHaveProperty("case:a");
  });

  test("null mockInterview clears a finished session", async () => {
    await drafts.mergeDrafts("u4", { mockInterview: { sessionId: "s1" } });
    await drafts.mergeDrafts("u4", { mockInterview: null });
    expect((await drafts.getDrafts("u4")).mockInterview).toBeUndefined();
  });

  test("keeps drafts isolated per user", async () => {
    await drafts.mergeDrafts("user_a", { resumeText: "A" });
    await drafts.mergeDrafts("user_b", { resumeText: "B" });
    expect((await drafts.getDrafts("user_a")).resumeText).toBe("A");
    expect((await drafts.getDrafts("user_b")).resumeText).toBe("B");
  });

  test("rejects oversized drafts", async () => {
    await expect(drafts.mergeDrafts("u3", { resumeText: "x".repeat(20001) })).rejects.toMatchObject({
      code: "DRAFT_TOO_LARGE",
    });
    await expect(
      drafts.mergeDrafts("u3", { jd: { content: "x".repeat(20001) } }),
    ).rejects.toMatchObject({ code: "DRAFT_TOO_LARGE" });
  });
});

describe("desktop draft shutdown flush", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("waits for an in-flight write and the newer draft queued behind it", async () => {
    vi.resetModules();
    let finishFirst!: (value: Response) => void;
    const first = new Promise<Response>((resolve) => { finishFirst = resolve; });
    const fetchMock = vi.fn().mockReturnValueOnce(first).mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = await import("@/lib/desktop-drafts-client");
    void client.saveDesktopDraft({ resumeText: "first edit" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    void client.saveDesktopDraft({ resumeText: "last edit before closing" });
    let flushed = false;
    const flush = client.flushDesktopDrafts().then(() => { flushed = true; });
    await Promise.resolve();
    expect(flushed).toBe(false);
    finishFirst(new Response("{}", { status: 200 }));
    await flush;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ resumeText: "last edit before closing" });
  });

  test("rejects shutdown acknowledgement when the latest draft cannot be saved", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 503 })));
    const client = await import("@/lib/desktop-drafts-client");
    void client.saveDesktopDraft({ trainingAnswers: { task_1: "unfinished answer" } });
    await expect(client.flushDesktopDrafts()).rejects.toThrow("desktop_drafts_not_saved");
  });
});
