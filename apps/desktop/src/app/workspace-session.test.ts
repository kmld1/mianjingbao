import { beforeEach, describe, expect, it } from "vitest";
import { createDefaultSession } from "@mianjingbao/contracts";
import { WorkspaceSessionStore } from "./workspace-session";
import { createObjectTab, openTab } from "./tab-store";

const KEY = "mjb.workspace-session";

describe("WorkspaceSessionStore (browser demo path)", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("没有存储时返回 recovered_missing 与默认会话", async () => {
    const store = new WorkspaceSessionStore();
    const { load, source } = await store.load();
    expect(source).toBe("browser-demo");
    expect(load.status).toBe("recovered_missing");
    expect(load.session).toEqual(createDefaultSession());
    expect(load.readOnly).toBe(false);
  });

  it("保存后可往返读取", async () => {
    const store = new WorkspaceSessionStore();
    const session = openTab(createDefaultSession(), createObjectTab("resume", "abc", "简历")).session;
    await store.save(session);
    const { load } = await store.load();
    expect(load.status).toBe("ok");
    expect(load.session.tabs[0]?.id).toBe("resume:abc");
  });

  it("损坏数据返回 recovered_corrupt 且不静默删除业务内容", async () => {
    sessionStorage.setItem(KEY, "{not json");
    const store = new WorkspaceSessionStore();
    const { load } = await store.load();
    expect(load.status).toBe("recovered_corrupt");
    expect(sessionStorage.getItem(KEY)).toBe("{not json");
  });

  it("非法会话写入被拒绝，不产生半写", async () => {
    const store = new WorkspaceSessionStore();
    const bad = {
      ...createDefaultSession(),
      tabs: [{ ...createObjectTab("resume", "abc", "x"), route: "/jd/abc" }],
    };
    await expect(store.save(bad)).rejects.toMatchObject({ code: "WORKSPACE_INVALID" });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("写入串行化：并发保存按顺序落盘", async () => {
    const store = new WorkspaceSessionStore();
    const first = openTab(createDefaultSession(), createObjectTab("resume", "a", "A")).session;
    const second = openTab(first, createObjectTab("resume", "b", "B")).session;
    await Promise.all([store.save(first), store.save(second)]);
    const { load } = await store.load();
    expect(load.session.tabs.map((tab) => tab.id)).toEqual(["resume:a", "resume:b"]);
  });
});