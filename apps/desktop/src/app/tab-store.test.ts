import titleVectors from "../../../../packages/contracts/test-vectors/workspace-titles.json";
import { describe, expect, it } from "vitest";
import {
  WORKSPACE_LIMITS,
  WORKSPACE_SESSION_VERSION,
  canonicalObjectRoute,
  createDefaultSession,
  parseObjectRoute,
  validateWorkspaceSession,
  workspaceTabId,
} from "@mianjingbao/contracts";
import {
  activateHome,
  activateSection,
  activeTab,
  closeOthers,
  closeTab,
  closeToRight,
  createObjectTab,
  emptySession,
  findTab,
  focusTab,
  moveTab,
  openTab,
  renameTab,
  restoreClosed,
  togglePin,
  totalTabCount,
} from "./tab-store";

function tab(entity: string, kind: "resume" | "jd" = "resume") {
  return createObjectTab(kind, entity, `对象 ${entity}`);
}

function sessionWith(entities: string[]) {
  let session = createDefaultSession();
  for (const entity of entities) {
    const result = openTab(session, tab(entity));
    if (!result.ok) throw new Error("unexpected limit");
    session = result.session;
  }
  return session;
}

describe("tab-store", () => {
  it("默认会话是 home + 空标签", () => {
    const session = createDefaultSession();
    expect(session.version).toBe(WORKSPACE_SESSION_VERSION);
    expect(session.tabs).toEqual([]);
    expect(session.activeView).toEqual({ type: "home" });
    expect(session.closed).toEqual([]);
  });

  it("tab.id 恒等于 kind:entityId，route 使用 canonical 映射", () => {
    const entry = tab("abc");
    expect(entry.id).toBe("resume:abc");
    expect(entry.route).toBe("/resume/abc");
    expect(workspaceTabId("resume", "abc")).toBe(entry.id);
    expect(canonicalObjectRoute("resume", "abc")).toBe(entry.route);
  });

  it("同一对象重复打开只聚焦，不新增", () => {
    let session = openTab(createDefaultSession(), tab("abc")).session;
    const before = session.tabs.length;
    const again = openTab(session, tab("abc"));
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.created).toBe(false);
    expect(again.session.tabs.length).toBe(before);
    expect(again.session.activeView).toEqual({ type: "tab", tabId: "resume:abc" });
  });

  it("同一 entityId 不同 kind 是两个不同对象", () => {
    let session = openTab(createDefaultSession(), tab("abc", "resume")).session;
    session = openTab(session, tab("abc", "jd")).session;
    expect(session.tabs.map((entry) => entry.id)).toEqual(["resume:abc", "jd:abc"]);
    expect(validateWorkspaceSession(session).ok).toBe(true);
  });

  it("第 10 个对象标签被拒绝且不替换现有标签", () => {
    const session = sessionWith(Array.from({ length: WORKSPACE_LIMITS.maxObjectTabs }, (_, i) => `e${i}`));
    const result = openTab(session, tab("overflow"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("limit_reached");
    expect(result.session.tabs).toHaveLength(WORKSPACE_LIMITS.maxObjectTabs);
    expect(result.session.tabs.some((entry) => entry.id === "resume:overflow")).toBe(false);
  });

  it("totalTabCount 恒为 home + 对象标签", () => {
    expect(totalTabCount(createDefaultSession())).toBe(1);
    expect(totalTabCount(sessionWith(["a", "b"]))).toBe(3);
  });

  it("关闭活动标签优先选择右邻，其次左邻，最后 home", () => {
    const session = sessionWith(["a", "b", "c"]);
    const middle = closeTab(session, "resume:b");
    expect(middle.activeView).toEqual({ type: "tab", tabId: "resume:c" });

    const last = closeTab(focusTab(session, "resume:c"), "resume:c");
    expect(last.activeView).toEqual({ type: "tab", tabId: "resume:b" });

    const only = closeTab(sessionWith(["a"]), "resume:a");
    expect(only.activeView).toEqual({ type: "home" });
  });

  it("关闭标签进入最近关闭栈，最近的在前，最多 9 条", () => {
    let session = sessionWith(["a", "b", "c"]);
    session = closeTab(session, "resume:b");
    session = closeTab(session, "resume:c");
    expect(session.closed.map((entry) => entry.id)).toEqual(["resume:c", "resume:b"]);

    let many = sessionWith(Array.from({ length: WORKSPACE_LIMITS.maxObjectTabs }, (_, i) => `x${i}`));
    for (let index = 0; index < WORKSPACE_LIMITS.maxObjectTabs; index += 1) {
      many = closeTab(many, `resume:x${index}`);
    }
    expect(many.closed).toHaveLength(WORKSPACE_LIMITS.maxClosedTabs);
  });

  it("恢复最近关闭的标签并激活；已打开时只聚焦", () => {
    let session = sessionWith(["a", "b"]);
    session = closeTab(session, "resume:a");
    const restored = restoreClosed(session);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.session.tabs.map((entry) => entry.id)).toEqual(["resume:b", "resume:a"]);
    expect(restored.session.activeView).toEqual({ type: "tab", tabId: "resume:a" });

    const again = restoreClosed(restored.session);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.reason).toBe("empty");
  });

  it("标签满额时拒绝恢复，不替换现有标签", () => {
    let session = sessionWith(Array.from({ length: WORKSPACE_LIMITS.maxObjectTabs }, (_, i) => `e${i}`));
    session = closeTab(session, "resume:e0");
    session = openTab(session, tab("fill")).session;
    const restored = restoreClosed(session);
    expect(restored.ok).toBe(false);
    if (restored.ok) return;
    expect(restored.reason).toBe("limit_reached");
  });

  it("关闭其他 / 关闭右侧正确保留目标", () => {
    const session = sessionWith(["a", "b", "c"]);
    const others = closeOthers(session, "resume:b");
    expect(others.tabs.map((entry) => entry.id)).toEqual(["resume:b"]);
    expect(others.activeView).toEqual({ type: "tab", tabId: "resume:b" });

    const right = closeToRight(session, "resume:a");
    expect(right.tabs.map((entry) => entry.id)).toEqual(["resume:a"]);
  });

  it("移动标签只改变顺序，不改变活动标签", () => {
    const session = focusTab(sessionWith(["a", "b", "c"]), "resume:b");
    const moved = moveTab(session, 0, 2);
    expect(moved.tabs.map((entry) => entry.id)).toEqual(["resume:b", "resume:c", "resume:a"]);
    expect(moved.activeView).toEqual({ type: "tab", tabId: "resume:b" });
  });

  it("固定/重命名/章节激活保持模型合法", () => {
    let session = sessionWith(["a"]);
    session = togglePin(session, "resume:a");
    expect(findTab(session, "resume:a")?.pinned).toBe(true);

    session = renameTab(session, "resume:a", "新标题");
    expect(findTab(session, "resume:a")?.title).toBe("新标题");

    session = activateSection(session, "library");
    expect(session.activeView).toEqual({ type: "section", key: "library" });
    expect(session.tabs).toHaveLength(1);

    session = activateHome(session);
    expect(session.activeView).toEqual({ type: "home" });
    expect(activeTab(session)).toBeUndefined();
    expect(validateWorkspaceSession(session).ok).toBe(true);
  });

  it("home 不在 tabs 数组中，因此不可关闭", () => {
    const session = createDefaultSession();
    const closed = closeTab(session, "home");
    expect(closed).toBe(session);
    expect(closed.activeView).toEqual({ type: "home" });
  });

  it("空会话工厂与默认会话一致", () => {
    expect(emptySession()).toEqual(createDefaultSession());
  });
});

describe("workspace contract validation", () => {
  it("canonical 路由通过，异常路由拒绝", () => {
    expect(parseObjectRoute("/resume/abc")).toEqual({ kind: "resume", entityId: "abc" });
    for (const route of [
      "https://evil.example/resume/abc",
      "/resume/../../etc",
      "/resume/a%2Fb",
      "/resume/a?x=1",
      "/resume/a#x",
      "//resume/abc",
      "/resume/abc/extra",
      "/unknown/abc",
      "/resume/",
    ]) {
      expect(parseObjectRoute(route), route).toBeNull();
    }
  });

  it("拒绝 identity 不一致的标签", () => {
    const base = createObjectTab("resume", "abc", "简历");
    expect(validateWorkspaceSession({ ...createDefaultSession(), tabs: [base] }).ok).toBe(true);

    const wrongKind = { ...base, route: "/jd/abc" };
    const wrongId = { ...base, id: "resume:xyz" };
    const wrongRouteId = { ...base, route: "/resume/xyz" };

    for (const tabValue of [wrongKind, wrongId, wrongRouteId]) {
      const result = validateWorkspaceSession({ ...createDefaultSession(), tabs: [tabValue] });
      expect(result.ok).toBe(false);
    }
  });

  it("activeView=tab 时 tabId 必须存在", () => {
    const result = validateWorkspaceSession({
      ...createDefaultSession(),
      activeView: { type: "tab", tabId: "resume:missing" },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("active_view.tab_missing");
  });

  it("未知 section 被拒绝", () => {
    const result = validateWorkspaceSession({
      ...createDefaultSession(),
      activeView: { type: "section", key: "admin" },
    });
    expect(result.ok).toBe(false);
  });

  it("超过 9 个对象标签被拒绝", () => {
    const tabs = Array.from({ length: 10 }, (_, index) => createObjectTab("resume", `e${index}`, "x"));
    const result = validateWorkspaceSession({ ...createDefaultSession(), tabs });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("tabs.too_many");
  });
});

describe("shared Rust / TypeScript title vectors", () => {
  it.each(titleVectors)("$name", ({ character, repeat, valid }) => {
    const tab = { ...createObjectTab("report", "title-vector", "Title"), title: character.repeat(repeat) };
    expect(validateWorkspaceSession({ ...createDefaultSession(), tabs: [tab] }).ok).toBe(valid);
  });

  it("truncates long titles on Unicode scalar boundaries", () => {
    const title = "a".repeat(119) + "🧩Z";
    const tab = createObjectTab("report", "emoji", title);
    expect(tab.title).toBe("a".repeat(119) + "🧩");
    expect(validateWorkspaceSession({ ...createDefaultSession(), tabs: [tab] }).ok).toBe(true);
  });

  it("rejects an unpaired surrogate before IPC", () => {
    const tab = { ...createObjectTab("report", "emoji", "Title"), title: "\ud800" };
    expect(validateWorkspaceSession({ ...createDefaultSession(), tabs: [tab] }).ok).toBe(false);
  });
});
