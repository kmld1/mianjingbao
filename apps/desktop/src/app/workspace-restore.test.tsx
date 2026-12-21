import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createDefaultSession,
  type WorkspaceSession,
  type WorkspaceSessionLoad,
  type WorkspaceSessionStatus,
  type WorkspaceTab,
} from "@mianjingbao/contracts";
import { I18nProvider } from "@/i18n";
import { ThemeProvider } from "@/theme/theme-context";
import { ToastProvider } from "@/components/ui/toast";
import { router } from "./router";
import { draftRegistry } from "./draft-registry";
import { WorkspaceSessionStore } from "./workspace-session";
import { createObjectTab, openTab } from "./tab-store";

/**
 * 启动恢复集成测试（Tauri IPC 路径）。
 *
 * 覆盖 MJB-G1A-SESSION-RESTORE-REPAIR-016 §四的恢复矩阵：
 * home / section / 对象标签恢复、四标签顺序、关闭重启、Section→对象→重启、
 * 异步 IPC 延迟、并发写入顺序、损坏会话、读取失败不写回、失效对象保留标签、
 * 初始 Home 不覆盖有效 Session、关闭前草稿保护。
 */

const box = vi.hoisted(() => ({
  disk: null as unknown,
  loadDelay: 0,
  loadError: null as unknown,
  writeDelay: 0,
  writes: [] as unknown[],
  closeHandlers: new Set<(event: { payload: number }) => void>(),
  closeCalls: 0,
  cancelledCloses: 0,
  listenerRegistrations: 0,
  listenerDelay: 0,
  listenerError: false,
  writeError: false,
  activeWrites: 0,
  maxOverlappingWrites: 0,
  writeDelays: [] as number[],
  locale: "zh-CN",
  pendingClose: null as number | null,
  closeId: 0,
  closeAcknowledgement: null as (() => Promise<void>) | null,
  closeTransportError: false,
  writeGate: null as (() => Promise<void>) | null,
}));

vi.mock("@/services/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/ipc")>();
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    ...actual,
    isTauri: () => true,
    ipc: {
      appInfo: async () => ({
        name: "面经宝",
        version: "0.1.0",
        tauriVersion: "2",
        platform: "windows",
        arch: "x86_64",
        contractVersion: "1",
      }),
      health: async () => ({
        status: "ok",
        database: "not_initialized",
        dataDir: null,
        checkedAt: "2026-11-20T00:00:00Z",
      }),
      getTheme: async () => ({ mode: "light" }),
      setTheme: async (mode: string) => ({ mode }),
      getAccent: async () => ({ accent: "ink" }),
      setAccent: async (accent: string) => ({ accent }),
      getLocale: async () => ({ locale: box.locale }),
      setLocale: async (locale: string) => ({ locale }),
      getWindowLayout: async () => ({ sidebarCollapsed: false, width: 1280, height: 860 }),
      setWindowLayout: async (layout: unknown) => layout,
      setSidebarCollapsed: async (sidebarCollapsed: boolean) => ({ sidebarCollapsed, width: 1280, height: 860 }),
      pendingWindowClose: async () => box.pendingClose,
      completeWindowClose: async (id: number, allow: boolean) => {
        if (id !== box.pendingClose) throw new Error("Unexpected close acknowledgement");
        if (box.closeTransportError) {
          box.closeTransportError = false;
          throw new Error("close acknowledgement was not delivered");
        }
        const acknowledge = box.closeAcknowledgement;
        box.closeAcknowledgement = null;
        box.pendingClose = null;
        if (acknowledge) await acknowledge();
        if (allow) box.closeCalls += 1;
        else box.cancelledCloses += 1;
      },
      getWorkspaceSession: async () => {
        if (box.loadDelay > 0) await sleep(box.loadDelay);
        if (box.loadError) throw box.loadError;
        return clone(box.disk);
      },
      setWorkspaceSession: async (session: unknown) => {
        const next = clone(session);
        box.writes.push(next);
        const delay = box.writeDelays.shift() ?? box.writeDelay;
        box.activeWrites += 1;
        box.maxOverlappingWrites = Math.max(box.maxOverlappingWrites, box.activeWrites);
        try {
          const gate = box.writeGate;
          box.writeGate = null;
          if (gate) await gate();
          if (delay > 0) await sleep(delay);
          if (box.writeError) throw new Error("preferences write failed");
          box.disk = { session: clone(next), status: "ok", readOnly: false };
          return next;
        } finally {
          box.activeWrites -= 1;
        }
      },
    },
    coachIpc: {
      ...actual.coachIpc,
      view: async () => ({libraryId: "test", enabled: false, caseId: "", plan: {}, preferences: {}, methods: [], facts: [], evidence: [], scheduled: [], recent: [], memoryIds: []}),
    },
    businessIpc: {
      ...actual.businessIpc,
      cases: { ...actual.businessIpc.cases, list: async () => [] },
      objects: {
        resolve: async (kind: string, entityId: string) => ({
          status: "STORAGE_UNAVAILABLE",
          kind,
          entityId,
        }),
      },
      library: {
        status: async () => ({
          status: "ready",
          databasePath: null,
          schemaVersion: 2,
          ownerId: "local_owner",
          counts: {
            resumes: 0,
            jobDescriptions: 0,
            analyses: 0,
            interviews: 0,
            trainingTasks: 0,
            reports: 0,
            history: 0,
            evidence: 0,
            memories: 0,
          },
          migration: null,
          sourceDiverged: false,
          checkedAt: "2026-11-20T00:00:00Z",
        }),
        importLegacy: async () => {
          throw new Error("import not available in this test");
        },
      },
      history: { list: async () => [] },
      mission: { ...actual.businessIpc.mission, today: async () => null },
      career: { ...actual.businessIpc.career, dailySuggestion: async () => null },
      resumes: { ...actual.businessIpc.resumes, list: async () => [] },
      jobDescriptions: { ...actual.businessIpc.jobDescriptions, list: async () => [] },
      analyses: { ...actual.businessIpc.analyses, list: async () => [] },
      reports: { ...actual.businessIpc.reports, list: async () => [] },
      ai: {
        ...actual.businessIpc.ai,
        settings: async () => ({
          mode: "local_only",
          activeProvider: null,
          providers: [],
          hasKeys: [],
        }),
        presets: async () => [],
      },
    },
    extendedIpc: {
      ...actual.extendedIpc,
      interviews: { ...actual.extendedIpc.interviews, list: async () => [] },
      training: {
        ...actual.extendedIpc.training,
        list: async () => [],
        skills: async () => [],
      },
      memory: { ...actual.extendedIpc.memory, list: async () => [] },
    },
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, handler: (event: { payload: number }) => void) => {
    box.listenerRegistrations += 1;
    if (box.listenerError) throw new Error("listener unavailable");
    box.closeHandlers.add(handler);
    if (box.listenerDelay) await new Promise((resolve) => setTimeout(resolve, box.listenerDelay));
    return () => box.closeHandlers.delete(handler);
  },
}));

function requestClose() {
  const id = box.pendingClose ?? ++box.closeId;
  box.pendingClose = id;
  box.closeHandlers.forEach((handler) => handler({ payload: id }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function acceptanceTabs(): WorkspaceTab[] {
  return [
    { id: "resume:owner-accept-1", kind: "resume", entityId: "owner-accept-1", title: "简历 A（验收）", route: "/resume/owner-accept-1", pinned: false },
    { id: "jd:owner-accept-2", kind: "jd", entityId: "owner-accept-2", title: "职位描述 B（验收）", route: "/jd/owner-accept-2", pinned: false },
    { id: "report:owner-accept-3", kind: "report", entityId: "owner-accept-3", title: "报告 C（验收）", route: "/report/owner-accept-3", pinned: false },
    { id: "case:owner-accept-4", kind: "case", entityId: "owner-accept-4", title: "A very long case title used to verify truncation and ellipsis in the tab strip", route: "/case/owner-accept-4", pinned: false },
  ];
}

function acceptanceSession(activeView: WorkspaceSession["activeView"]): WorkspaceSession {
  return { version: 1, tabs: acceptanceTabs(), activeView, closed: [] };
}

function setDisk(
  session: WorkspaceSession,
  status: WorkspaceSessionStatus = "ok",
  readOnly = false,
): void {
  const load: WorkspaceSessionLoad = { session, status, readOnly };
  box.disk = load;
}

beforeEach(() => {
  box.loadDelay = 0;
  box.loadError = null;
  box.writeDelay = 0;
  box.writes.length = 0;
  box.closeHandlers.clear();
  box.cancelledCloses = 0;
  box.listenerRegistrations = 0;
  box.listenerDelay = 0;
  box.listenerError = false;
  box.writeError = false;
  box.activeWrites = 0;
  box.maxOverlappingWrites = 0;
  box.writeDelays = [];
  box.locale = "zh-CN";
  box.pendingClose = null;
  box.closeId = 0;
  box.closeCalls = 0;
  box.closeAcknowledgement = null;
  box.closeTransportError = false;
  box.writeGate = null;
  box.disk = null;
});

afterEach(() => {
  cleanup();
  draftRegistry.clear();
});

interface RenderedApp {
  router: ReturnType<typeof createMemoryRouter>;
  navs: string[];
  unmount: () => void;
}

function renderApp(path: string, { strict = false, history = [path] } = {}): RenderedApp {
  const memoryRouter = createMemoryRouter(router.routes, { initialEntries: history });
  const navs: string[] = [];
  memoryRouter.subscribe(() => {
    navs.push(memoryRouter.state.location.pathname);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <RouterProvider router={memoryRouter} />
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { router: memoryRouter, navs, unmount: view.unmount };
}

async function waitForTabs() {
  const tablist = await screen.findByRole("tablist");
  await within(tablist).findAllByRole("tab");
  return tablist;
}


describe("启动恢复：activeView → 路由", () => {
  it("activeView=home：恢复工作台，不产生任何写入", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    const { router: appRouter } = renderApp("/");
    const tablist = await waitForTabs();

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/dashboard"));
    await within(tablist).findByRole("tab", { name: "工作台" });
    expect(within(tablist).getByRole("tab", { name: "工作台" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await sleep(20);
    expect(box.writes).toEqual([]);
  });

  it("activeView=section:history：恢复历史 Section，不写回 home", async () => {
    setDisk(acceptanceSession({ type: "section", key: "history" }));
    const { router: appRouter, navs } = renderApp("/");
    const tablist = await waitForTabs();

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/history"));
    expect(within(tablist).getByRole("tab", { name: "工作台" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(
      screen.getAllByRole("link", { name: "历史" }).some((link) => link.getAttribute("aria-current") === "page"),
    ).toBe(true);

    await sleep(20);
    expect(box.writes).toEqual([]);
    expect(navs).not.toContain("/dashboard");
  });

  it("activeView=tab:report：恢复对象标签，不写回 home，四标签顺序不变", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const { router: appRouter, navs } = renderApp("/");
    const tablist = await waitForTabs();

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/report/owner-accept-3"));
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label") ?? tab.textContent)).toEqual([
      "工作台",
      "简历 A（验收）×",
      "职位描述 B（验收）×",
      "报告 C（验收）×",
      "A very long case title used to verify truncation and ellipsis in the tab strip×",
    ]);
    expect(within(tablist).getByRole("tab", { name: /报告 C（验收）/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // 失效对象不得被删除：默认解析器是 STORAGE_UNAVAILABLE。
    expect(await screen.findByText("本地资料库尚未接入，无法读取该对象。标签已保留。")).toBeInTheDocument();

    await sleep(20);
    expect(box.writes).toEqual([]);
    expect(navs).not.toContain("/dashboard");
  });

  it("activeView=tab 指向不存在的标签时按损坏会话处理，不写回", async () => {
    setDisk(createDefaultSession(), "recovered_corrupt");
    const { router: appRouter } = renderApp("/");
    await waitForTabs();

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/dashboard"));
    expect(await screen.findByRole("alert")).toHaveTextContent("工作区数据已损坏");
    await sleep(20);
    expect(box.writes).toEqual([]);
  });
});

describe("关闭 / 重启链路", () => {
  it("切换 Report 后关闭并重启：恢复 Report", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    const first = renderApp("/");
    const tablist = await waitForTabs();
    fireEvent.click(within(tablist).getByRole("tab", { name: /报告 C（验收）/ }));

    await waitFor(() =>
      expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({
        type: "tab",
        tabId: "report:owner-accept-3",
      }),
    );
    first.unmount();

    const second = renderApp("/");
    await waitFor(() => expect(second.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const restored = await screen.findByRole("tablist");
    expect(within(restored).getByRole("tab", { name: /报告 C（验收）/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("Section → 对象 → 关闭 → 重启：恢复对象标签与视图", async () => {
    setDisk(acceptanceSession({ type: "section", key: "history" }));
    const first = renderApp("/");
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/history"));

    await act(async () => {
      await first.router.navigate("/report/owner-accept-3");
    });
    await waitFor(() =>
      expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({
        type: "tab",
        tabId: "report:owner-accept-3",
      }),
    );
    first.unmount();

    const second = renderApp("/");
    await waitFor(() => expect(second.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const tablist = await screen.findByRole("tablist");
    expect(within(tablist).getByRole("tab", { name: /报告 C（验收）/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(box.writes.filter((entry) => (entry as WorkspaceSession).activeView.type === "home")).toEqual([]);
  });

  it("启动完成前关闭标签后重启：只恢复关闭后剩余的标签", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const first = renderApp("/");
    const tablist = await waitForTabs();
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));

    fireEvent.click(
      within(within(tablist).getByRole("tab", { name: /简历 A（验收）/ })).getByRole("button", { name: /关闭/ }),
    );
    await waitFor(() =>
      expect((box.disk as WorkspaceSessionLoad).session.tabs.map((tab) => tab.id)).not.toContain(
        "resume:owner-accept-1",
      ),
    );
    first.unmount();

    const second = renderApp("/");
    await waitFor(() => expect(second.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const restored = await screen.findByRole("tablist");
    expect(within(restored).queryByRole("tab", { name: /简历 A（验收）/ })).toBeNull();
    expect(within(restored).getAllByRole("tab")).toHaveLength(4);
  });

  it("关闭 Report 标签后重启：不恢复已关闭标签，回退到右邻", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const first = renderApp("/");
    const tablist = await waitForTabs();
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));

    const reportTab = within(tablist).getByRole("tab", { name: /报告 C（验收）/ });
    fireEvent.click(within(reportTab).getByRole("button", { name: /关闭/ }));

    await waitFor(() =>
      expect((box.disk as WorkspaceSessionLoad).session.tabs.map((tab) => tab.id)).not.toContain(
        "report:owner-accept-3",
      ),
    );
    expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({
      type: "tab",
      tabId: "case:owner-accept-4",
    });
    expect((box.disk as WorkspaceSessionLoad).session.closed.map((tab) => tab.id)).toContain(
      "report:owner-accept-3",
    );
    first.unmount();

    const second = renderApp("/");
    await waitFor(() => expect(second.router.state.location.pathname).toBe("/case/owner-accept-4"));
    const restored = await screen.findByRole("tablist");
    expect(within(restored).queryByRole("tab", { name: /报告 C（验收）/ })).toBeNull();
    expect(within(restored).getByRole("tab", { name: /A very long case title/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(restored).getAllByRole("tab")).toHaveLength(4);
  });
});

describe("异步 IPC 与写入顺序", () => {
  it("IPC 延迟 80ms：恢复目标仍优先，且不出现 /dashboard 覆盖", async () => {
    box.loadDelay = 80;
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const { router: appRouter, navs } = renderApp("/");
    const tablist = await waitForTabs();

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/report/owner-accept-3"));
    expect(within(tablist).getByRole("tab", { name: /报告 C（验收）/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await sleep(30);
    expect(box.writes).toEqual([]);
    expect(navs).not.toContain("/dashboard");
  });

  it("并发保存按调用顺序落盘，后一次状态胜出", async () => {
    box.writeDelay = 30;
    setDisk(createDefaultSession());
    const store = new WorkspaceSessionStore();
    const first = openTab(createDefaultSession(), createObjectTab("resume", "a", "A")).session;
    const second = openTab(first, createObjectTab("jd", "b", "B")).session;

    await Promise.all([store.save(first), store.save(second)]);

    expect(box.writes.map((entry) => (entry as WorkspaceSession).tabs.length)).toEqual([1, 2]);
    expect((box.disk as WorkspaceSessionLoad).session.tabs.map((tab) => tab.id)).toEqual([
      "resume:a",
      "jd:b",
    ]);
  });

  it.each([
    ["简历", "报告"],
    ["简历", "职位描述", "报告"],
    ["历史", "报告"],
    ["工作台", "报告"],
    ["简历", "职位描述", "Case", "工作台", "历史", "职位描述", "报告", "简历", "Case", "报告"],
  ].map((views) => ({ views })))("最后一次视图选择在延迟 IPC 后落盘 ($views)", async ({ views }) => {
    const target = { type: "tab", tabId: "report:owner-accept-3" } as const;
    setDisk(acceptanceSession(target));
    // Seed the delay sequence so failures can be reproduced. The first write
    // takes longer than any later IPC would take if invoked concurrently.
    let seed = 19;
    box.writeDelays = [120, ...views.slice(1).map(() => {
      seed = (seed * 16807) % 2147483647;
      return (seed % 36) + 1;
    })];
    const first = renderApp("/", { strict: true });
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));
    for (const view of views) {
      if (view === "历史") {
        fireEvent.click(screen.getAllByRole("link", { name: "历史" })[0]!);
        await waitFor(() => expect(first.router.state.location.pathname).toBe("/history"));
      } else {
        const tab = screen.getByRole("tab", { name: new RegExp(view, "i") });
        fireEvent.click(tab);
        await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
      }
    }
    await waitFor(() => {
      expect(box.writes).toHaveLength(views.length);
      expect(box.writes.at(-1)).toMatchObject({ activeView: target });
      expect(box.activeWrites).toBe(0);
      expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual(target);
    });
    expect(box.maxOverlappingWrites).toBe(1);
    first.unmount();
    const restarted = renderApp("/");
    await waitFor(() => expect(restarted.router.state.location.pathname).toBe("/report/owner-accept-3"));
  });

  it("原生关闭等待已开始的工作区写入", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    box.writeDelay = 180;
    renderApp("/");
    const tabs = await waitForTabs();
    fireEvent.click(await within(tabs).findByRole("tab", { name: /报告 C/ }));
    await waitFor(() => expect(box.writes).toHaveLength(1));
    await act(async () => {
      requestClose();
      requestClose();
    });
    expect(box.closeCalls).toBe(0);
    await waitFor(() => expect(box.closeCalls).toBe(1));
    expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({
      type: "tab", tabId: "report:owner-accept-3",
    });
  });

  it("侧栏不卸载保存失败的草稿", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const { router: appRouter } = renderApp("/");
    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/report/owner-accept-3"));
    draftRegistry.register("report:owner-accept-3", async () => ({ status: "blocked" }));
    fireEvent.click(screen.getAllByRole("link", { name: "历史" })[0]!);
    expect(await screen.findByRole("dialog", { name: "草稿尚未保存" })).toBeInTheDocument();
    expect(appRouter.state.location.pathname).toBe("/report/owner-accept-3");
  });

  it("会话读取失败后导航不得用默认会话覆盖磁盘", async () => {
    box.loadError = new Error("preferences read failed");
    const { router: appRouter } = renderApp("/");
    await waitForTabs();

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/dashboard"));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法恢复上次工作区");

    fireEvent.click(screen.getAllByRole("link", { name: "历史" })[0]!);
    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/history"));
    await sleep(30);
    expect(box.writes).toEqual([]);
  });
});

describe("窗口关闭前的草稿保护（SEC-02D 逻辑）", () => {
  it("草稿 flush 阻塞时阻止关闭并提示", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    renderApp("/");
    await waitForTabs();
    await waitFor(() => expect(box.closeHandlers.size).toBeGreaterThan(0));

    draftRegistry.register("report:owner-accept-3", async () => ({
      status: "blocked",
      message: "草稿未能保存",
    }));
    await act(async () => requestClose());

    expect(box.closeCalls).toBe(0);
    expect(await screen.findByRole("dialog", { name: "草稿尚未保存" })).toBeInTheDocument();
  });

  it("无草稿时允许关闭", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    renderApp("/");
    await waitForTabs();
    await waitFor(() => expect(box.closeHandlers.size).toBeGreaterThan(0));

    await act(async () => requestClose());

    expect(box.closeCalls).toBe(1);
  });
  it("关闭在多次写入落盘后退出，之后恢复最终视图", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    box.writeDelays = [160, 10, 20];
    const first = renderApp("/");
    for (const title of [/报告 C/, /职位描述 B/, /简历 A/]) {
      const tab = await screen.findByRole("tab", { name: title });
      fireEvent.click(tab);
      await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    }
    await act(async () => requestClose());
    expect(box.closeCalls).toBe(0);
    await waitFor(() => expect(box.closeCalls).toBe(1));
    expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({
      type: "tab", tabId: "resume:owner-accept-1",
    });
    first.unmount();
    const reopened = renderApp("/");
    await waitFor(() => expect(reopened.router.state.location.pathname).toBe("/resume/owner-accept-1"));
  });

  it("写入失败时取消窗口关闭，重试持久化后才能退出", async () => {
    box.writeDelay = 40;
    box.writeError = true;
    setDisk(acceptanceSession({ type: "home" }));
    renderApp("/");
    fireEvent.click(await screen.findByRole("tab", { name: /报告 C/ }));
    await waitFor(() => expect(box.writes).toHaveLength(1));
    await act(async () => requestClose());
    await waitFor(() => expect(box.cancelledCloses).toBe(1));
    expect(box.closeCalls).toBe(0);
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("工作区状态未能保存");
    expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({ type: "home" });
    box.writeError = false;
    fireEvent.click(within(failure).getByRole("button", { name: "重试" }));
    await waitFor(() => expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual({
      type: "tab", tabId: "report:owner-accept-3",
    }));
    await act(async () => requestClose());
    await waitFor(() => expect(box.closeCalls).toBe(1));
  });

  it("StrictMode 迟到的订阅被注销，启动时的原生请求仍可恢复", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    box.listenerDelay = 100;
    box.pendingClose = 1;
    const first = renderApp("/", { strict: true });
    await waitFor(() => expect(box.listenerRegistrations).toBe(2));
    await waitFor(() => expect(box.closeHandlers.size).toBe(1));
    await waitFor(() => expect(box.closeCalls).toBe(1));
    first.unmount();
    expect(box.closeHandlers.size).toBe(0);
  });

  it("订阅失败有明确提示并可重试", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    box.listenerError = true;
    renderApp("/");
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("无法启动窗口关闭处理");
    box.listenerError = false;
    fireEvent.click(within(failure).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(box.closeHandlers.size).toBe(1));
    await act(async () => requestClose());
    await waitFor(() => expect(box.closeCalls).toBe(1));
  });

  it("放弃一个草稿后，仍须处理下一个阻塞草稿才能关闭", async () => {
    const active = "report:owner-accept-3";
    setDisk(acceptanceSession({ type: "tab", tabId: active }));
    const first = renderApp("/");
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));
    draftRegistry.register(active, async () => ({ status: "blocked", message: "A blocked" }));
    draftRegistry.register("resume:owner-accept-1", async () => ({ status: "blocked", message: "B blocked" }));
    await act(async () => requestClose());
    const dialog = await screen.findByRole("dialog", { name: "草稿尚未保存" });
    expect(dialog).toHaveTextContent("A blocked");
    fireEvent.click(within(dialog).getByRole("button", { name: "放弃修改" }));
    const confirm = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(confirm).getByRole("button", { name: "放弃并继续" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "草稿尚未保存" })).toHaveTextContent("B blocked"));
    expect(box.closeCalls).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "保留草稿并取消" }));
    await waitFor(() => expect(box.cancelledCloses).toBe(1));
    expect(box.closeCalls).toBe(0);
    expect(first.router.state.location.pathname).toBe("/report/owner-accept-3");
  });

});
describe("Router draft guard", () => {
  it.each([
    { name: "Home", navigate: () => fireEvent.click(screen.getByRole("tab", { name: "工作台" })) },
    { name: "object shortcut", navigate: () => fireEvent.keyDown(window, { key: "2", ctrlKey: true }) },
    { name: "router link", navigate: (app: RenderedApp) => { void app.router.navigate("/library"); } },
    { name: "history back", navigate: (app: RenderedApp) => { void app.router.navigate(-1); } },
    { name: "close active tab", navigate: () => fireEvent.click(within(screen.getByRole("tab", { name: /报告 C/ })).getByRole("button", { name: /关闭/ })) },
    { name: "reopen tab", navigate: () => fireEvent.keyDown(window, { key: "T", ctrlKey: true, shiftKey: true }) },
  ])("$name preserves the draft if saving fails", async ({ navigate }) => {
    const active = "report:owner-accept-3";
    const session = acceptanceSession({ type: "tab", tabId: active });
    session.closed = [createObjectTab("resume", "other", "Closed")];
    setDisk(session);
    const view = renderApp("/", { history: ["/settings", "/report/owner-accept-3"] });
    await screen.findByRole("tab", { name: /报告 C/ });
    const flush = vi.fn(async () => ({ status: "blocked" as const }));
    draftRegistry.register(active, flush);
    await act(async () => navigate(view));
    expect(await screen.findByRole("dialog", { name: "草稿尚未保存" })).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe("/report/owner-accept-3");
    expect(flush).toHaveBeenCalledOnce();
    expect(box.writes).toEqual([]);
  });

  it("uses the current locale for recovery and Report status text", async () => {
    box.locale = "en";
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    renderApp("/");
    expect(await screen.findByText("The tab is kept. You can retry when the local library is available.")).toBeInTheDocument();
    expect(screen.queryByText("标签已保留。待本地资料库可用后，可重试读取。")).toBeNull();
  });
});

describe("Independent session and close regressions", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((complete) => { resolve = complete; });
    return { promise, resolve };
  }

  it.each([
    ["/jd/owner-accept-2", "/report/owner-accept-3"],
    ["/jd/owner-accept-2", "/resume/owner-accept-1", "/report/owner-accept-3"],
    Array.from({ length: 10 }, (_, i) => i % 2 === 0 ? "/jd/owner-accept-2" : "/report/owner-accept-3"),
  ].map((paths) => ({ paths })))("drains a manually gated first write after $paths.length switches", async ({ paths }) => {
    const finalView = { type: "tab", tabId: "report:owner-accept-3" } as const;
    setDisk(acceptanceSession(finalView));
    const first = renderApp("/", { strict: true });
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const gate = deferred<void>();
    box.writeGate = () => gate.promise;
    for (const path of paths) {
      await act(async () => { await first.router.navigate(path, { flushSync: true }); });
    }
    expect(box.writes).toHaveLength(1);
    expect(box.activeWrites).toBe(1);
    await act(async () => requestClose());
    expect(box.closeCalls).toBe(0);
    await act(async () => gate.resolve());
    await waitFor(() => expect(box.closeCalls).toBe(1));
    expect(box.writes).toHaveLength(paths.length);
    expect(box.maxOverlappingWrites).toBe(1);
    expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual(finalView);
    first.unmount();
    const restarted = renderApp("/");
    await waitFor(() => expect(restarted.router.state.location.pathname).toBe("/report/owner-accept-3"));
  });

  it("handles a second native request while the first cancellation response is in transit", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const first = renderApp("/");
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const unregister = draftRegistry.register("report:owner-accept-3", async () => ({ status: "blocked" }));
    await act(async () => requestClose());
    await screen.findByRole("dialog");
    const acknowledgement = deferred<void>();
    box.closeAcknowledgement = () => acknowledgement.promise;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "保留草稿并取消" })));
    expect(box.pendingClose).toBeNull();
    unregister();
    await act(async () => requestClose());
    await act(async () => acknowledgement.resolve());
    await waitFor(() => expect(box.cancelledCloses).toBe(1));
    await waitFor(() => expect(box.closeCalls).toBe(1));
    expect(box.pendingClose).toBeNull();
  });

  it("checks drafts registered while another draft is saving before allowing close", async () => {
    setDisk(acceptanceSession({ type: "tab", tabId: "report:owner-accept-3" }));
    const first = renderApp("/");
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const save = deferred<{ status: "saved" }>();
    draftRegistry.register("report:owner-accept-3", () => save.promise);
    await act(async () => requestClose());
    const other = vi.fn(async () => ({ status: "blocked" as const }));
    draftRegistry.register("resume:owner-accept-1", other);
    await act(async () => save.resolve({ status: "saved" }));
    expect(box.closeCalls).toBe(0);
    expect(other).toHaveBeenCalledOnce();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("retries the same native close ID if its acknowledgement never reached Rust", async () => {
    setDisk(acceptanceSession({ type: "home" }));
    renderApp("/");
    await waitForTabs();
    box.closeTransportError = true;
    await act(async () => requestClose());
    expect(await screen.findByRole("alert")).toHaveTextContent("无法关闭窗口，请重试。");
    const id = box.pendingClose;
    expect(typeof id).toBe("number");
    expect(box.closeCalls).toBe(0);
    await act(async () => requestClose());
    expect(box.closeCalls).toBe(1);
    expect(box.pendingClose).toBeNull();
  });

  it("uses one explicit discard for the replacement registration that reported an error", async () => {
    const activeView = { type: "tab", tabId: "report:owner-accept-3" } as const;
    setDisk(acceptanceSession(activeView));
    const app = renderApp("/");
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const first = deferred<{ status: "saved" }>();
    const firstHandler = vi.fn(() => first.promise);
    draftRegistry.register(activeView.tabId, firstHandler);
    await act(async () => requestClose());
    expect(firstHandler).toHaveBeenCalledOnce();
    const replacement = vi.fn(async () => ({ status: "blocked" as const }));
    draftRegistry.register(activeView.tabId, replacement);
    await act(async () => first.resolve({ status: "saved" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "放弃修改" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "放弃并继续" }));
    await waitFor(() => expect(box.closeCalls).toBe(1));
    expect(replacement).toHaveBeenCalledOnce();
  });

  it("keeps the loaded sidebar view after cancelling a deferred draft failure", async () => {
    const activeView = { type: "tab", tabId: "report:owner-accept-3" } as const;
    setDisk(acceptanceSession(activeView));
    const first = renderApp("/");
    await waitFor(() => expect(first.router.state.location.pathname).toBe("/report/owner-accept-3"));
    const save = deferred<{ status: "blocked" }>();
    const flush = vi.fn(() => save.promise);
    draftRegistry.register(activeView.tabId, flush);
    fireEvent.click(screen.getAllByRole("link", { name: "历史" })[0]!);
    await waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(first.router.state.location.pathname).toBe("/report/owner-accept-3");
    await act(async () => save.resolve({ status: "blocked" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "保留草稿并取消" }));
    expect(first.router.state.location.pathname).toBe("/report/owner-accept-3");
    expect((box.disk as WorkspaceSessionLoad).session.activeView).toEqual(activeView);
    expect(box.writes).toEqual([]);
  });
});
