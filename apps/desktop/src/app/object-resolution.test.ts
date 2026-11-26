import { draftRegistry } from "./draft-registry";
import { describe, expect, it, vi } from "vitest";
import { createDefaultSession } from "@mianjingbao/contracts";
import { createObjectTab, openTab } from "./tab-store";
import {
  isRetainableStatus,
  resolveSessionTabs,
  storageUnavailableResolver,
  type ObjectResolver,
} from "./object-resolution";

function sessionWithResume() {
  return openTab(createDefaultSession(), createObjectTab("resume", "abc", "简历")).session;
}

describe("object-resolution (SEC-03)", () => {
  it("CONFIRMED_DELETED 是唯一会被自动丢弃的状态", async () => {
    const resolver: ObjectResolver = async () => ({ status: "CONFIRMED_DELETED" });
    const outcome = await resolveSessionTabs(sessionWithResume(), resolver);
    expect(outcome.dropped.map((tab) => tab.id)).toEqual(["resume:abc"]);
    expect(outcome.session.tabs).toHaveLength(0);
    expect(outcome.session.activeView).toEqual({ type: "home" });
  });

  it.each(["TEMPORARILY_UNAVAILABLE", "STORAGE_UNAVAILABLE", "READ_ERROR"] as const)(
    "%s 保留标签并可重试",
    async (status) => {
      const resolver: ObjectResolver = async () => ({ status, detail: "retry" });
      const outcome = await resolveSessionTabs(sessionWithResume(), resolver);
      expect(outcome.dropped).toHaveLength(0);
      expect(outcome.session.tabs).toHaveLength(1);
      expect(outcome.retained[0]?.resolution.status).toBe(status);
      expect(outcome.session.activeView).toEqual({ type: "tab", tabId: "resume:abc" });
    },
  );

  it("VALID 保留标签并可更新标题", async () => {
    const resolver: ObjectResolver = async () => ({ status: "VALID", title: "新标题" });
    const outcome = await resolveSessionTabs(sessionWithResume(), resolver);
    expect(outcome.session.tabs[0]?.title).toBe("新标题");
    expect(outcome.retained).toHaveLength(0);
  });

  it("解析器抛错视为 READ_ERROR，不当作删除", async () => {
    const resolver: ObjectResolver = async () => {
      throw new Error("boom");
    };
    const outcome = await resolveSessionTabs(sessionWithResume(), resolver);
    expect(outcome.dropped).toHaveLength(0);
    expect(outcome.retained[0]?.resolution.status).toBe("READ_ERROR");
  });

  it("默认解析器永远返回 STORAGE_UNAVAILABLE，绝不判定删除", async () => {
    const resolution = await storageUnavailableResolver("resume", "abc");
    expect(resolution.status).toBe("STORAGE_UNAVAILABLE");
    expect(isRetainableStatus(resolution.status)).toBe(true);
    const outcome = await resolveSessionTabs(sessionWithResume(), storageUnavailableResolver);
    expect(outcome.dropped).toHaveLength(0);
  });

  it("被丢弃的标签同时从最近关闭栈移除", async () => {
    let session = openTab(createDefaultSession(), createObjectTab("resume", "gone", "旧")).session;
    session = openTab(session, createObjectTab("resume", "keep", "留")).session;
    session = { ...session, closed: [createObjectTab("resume", "gone", "旧")] };
    const resolver: ObjectResolver = async (_kind, entityId) =>
      entityId === "gone" ? { status: "CONFIRMED_DELETED" } : { status: "VALID", title: "keep" };
    const outcome = await resolveSessionTabs(session, resolver);
    expect(outcome.session.closed).toHaveLength(0);
  });

  it("批量解析不会因为一个对象失败而丢弃其他对象", async () => {
    let session = sessionWithResume();
    session = openTab(session, createObjectTab("jd", "def", "JD")).session;
    const resolver = vi.fn(async (kind: string, entityId: string) => {
      if (entityId === "abc") throw new Error("read");
      return { status: "VALID" as const, title: `${kind}:${entityId}` };
    });
    const outcome = await resolveSessionTabs(session, resolver as unknown as ObjectResolver);
    expect(outcome.session.tabs).toHaveLength(2);
    expect(outcome.retained.map((entry) => entry.tab.id)).toEqual(["resume:abc"]);
  });
  it("registration blocks automatic removal even when deletion is confirmed", async () => {
    const original = sessionWithResume();
    const dispose = draftRegistry.register("resume:abc", async () => ({ status: "blocked" }));
    try {
      const result = await resolveSessionTabs(original, async () => ({ status: "CONFIRMED_DELETED" }));
      expect(result.session).toEqual(original);
      expect(result.dropped).toEqual([]);
    } finally {
      dispose();
    }
  });

  it("removing the active deleted object returns Home even with other tabs", async () => {
    const original = openTab(sessionWithResume(), createObjectTab("jd", "gone", "Gone")).session;
    const result = await resolveSessionTabs(original, async (_kind, id) =>
      id === "gone" ? { status: "CONFIRMED_DELETED" } : { status: "VALID" },
    );
    expect(result.session.activeView).toEqual({ type: "home" });
    expect(result.session.tabs.map((tab) => tab.id)).toEqual(["resume:abc"]);
  });

});