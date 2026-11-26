import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@/i18n";
import { ThemeProvider } from "@/theme/theme-context";
import { ToastProvider } from "@/components/ui/toast";
import { router } from "./router";
import { AppShell } from "./app-shell";
import { draftRegistry } from "./draft-registry";

vi.mock("@/services/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/ipc")>();
  return { ...actual, isTauri: vi.fn(() => false) };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: () => Promise.resolve(() => {}),
    close: () => Promise.resolve(),
  }),
}));

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  draftRegistry.clear();
  vi.restoreAllMocks();
});

function renderAt(path: string) {
  const memoryRouter = createMemoryRouter(router.routes, { initialEntries: [path] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <RouterProvider router={memoryRouter} />
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe("AppShell chrome", () => {
  it("侧栏包含 6 项主导航与工具区（资料库、设置）", async () => {
    renderAt("/dashboard");
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    for (const label of ["工作台", "岗位准备", "模拟面试", "训练中心", "成长", "历史", "本地资料库", "设置"]) {
      expect(nav.textContent, label).toContain(label);
    }
  });

  it("当前路由标记 aria-current=page", async () => {
    renderAt("/settings");
    await screen.findByRole("navigation", { name: "主导航" });
    const current = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.some((link) => (link.textContent ?? "").includes("设置"))).toBe(true);
  });

  it("品牌只在工作区栏出现一次，侧栏不重复", async () => {
    const { container } = renderAt("/dashboard");
    await screen.findByRole("navigation", { name: "主导航" });
    expect(container.querySelectorAll(".mjb-chrome-brand")).toHaveLength(1);
    expect(container.querySelector(".mjb-sidebar")?.querySelector(".mjb-chrome-brand")).toBeNull();
  });

  it("home 标签始终存在且没有关闭按钮", async () => {
    renderAt("/dashboard");
    const tablist = await screen.findByRole("tablist");
    const home = within(tablist).getByRole("tab", { name: "工作台" });
    expect(home).toBeInTheDocument();
    expect(within(home).queryByRole("button")).toBeNull();
  });

  it("打开对象路由会创建对象标签，且 tab.id 为 kind:entityId", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    const tab = await within(tablist).findByRole("tab", { name: /职位描述/ });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(within(tab).getByRole("button", { name: /关闭/ })).toBeInTheDocument();

    const stored = JSON.parse(sessionStorage.getItem("mjb.workspace-session") ?? "{}");
    expect(stored.tabs?.[0]?.id).toBe("jd:abc");
    expect(stored.tabs?.[0]?.route).toBe("/jd/abc");
  });

  it("Section Landing 不产生对象标签", async () => {
    renderAt("/library");
    const tablist = await screen.findByRole("tablist");
    await waitFor(() => {
      expect(within(tablist).getAllByRole("tab")).toHaveLength(1);
    });
    expect(within(tablist).getByRole("tab", { name: "工作台" })).toBeInTheDocument();
  });

  it("重复打开同一对象只产生一个标签", async () => {
    renderAt("/resume/abc");
    let tablist = await screen.findByRole("tablist");
    await within(tablist).findByRole("tab", { name: /简历/ });
    cleanup();

    renderAt("/resume/abc");
    tablist = await screen.findByRole("tablist");
    await waitFor(() => {
      expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
    });
  });

  it("未知路由回工作台且不创建标签", async () => {
    const { container } = renderAt("/does-not-exist");
    const tablist = await screen.findByRole("tablist");
    await waitFor(() => {
      expect(within(tablist).getAllByRole("tab")).toHaveLength(1);
    });
    expect(container.querySelector(".mjb-shell")).toBeInTheDocument();
  });

  it("草稿阻塞时切换标签被阻止并显示可操作对话框", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    const objectTab = await within(tablist).findByRole("tab", { name: /职位描述/ });
    expect(objectTab).toHaveAttribute("aria-selected", "true");

    draftRegistry.register("jd:abc", async () => ({ status: "blocked", message: "草稿未能保存" }));

    fireEvent.click(within(tablist).getByRole("tab", { name: "工作台" }));

    const dialog = await screen.findByRole("dialog", { name: "草稿尚未保存" });
    expect(dialog).toHaveTextContent("草稿未能保存");
    expect(within(dialog).getByRole("button", { name: "重试保存" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "放弃修改" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "保留草稿并取消" })).toBeInTheDocument();

    // 视图没有被切换。
    expect(within(tablist).getByRole("tab", { name: /职位描述/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("放弃修改需要二次确认", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    await within(tablist).findByRole("tab", { name: /职位描述/ });
    draftRegistry.register("jd:abc", async () => ({ status: "blocked" }));

    fireEvent.click(within(tablist).getByRole("tab", { name: "工作台" }));
    const first = await screen.findByRole("dialog", { name: "草稿尚未保存" });
    fireEvent.click(within(first).getByRole("button", { name: "放弃修改" }));

    const confirm = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    expect(within(confirm).getByRole("button", { name: "返回编辑" })).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "返回编辑" }));

    // 取消后仍停留在原视图。
    expect(within(tablist).getByRole("tab", { name: /职位描述/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("清理的视图（无草稿）切换正常", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    await within(tablist).findByRole("tab", { name: /职位描述/ });
    draftRegistry.register("jd:abc", async () => ({ status: "saved" }));

    fireEvent.click(within(tablist).getByRole("tab", { name: "工作台" }));
    await waitFor(() => {
      expect(within(tablist).getByRole("tab", { name: "工作台" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
  });

  it("确认放弃后切换才生效", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    await within(tablist).findByRole("tab", { name: /职位描述/ });
    draftRegistry.register("jd:abc", async () => ({ status: "blocked" }));

    fireEvent.click(within(tablist).getByRole("tab", { name: "工作台" }));
    const first = await screen.findByRole("dialog", { name: "草稿尚未保存" });
    fireEvent.click(within(first).getByRole("button", { name: "放弃修改" }));
    const confirm = await screen.findByRole("dialog", { name: "放弃未保存的修改？" });
    fireEvent.click(within(confirm).getByRole("button", { name: "放弃并继续" }));

    await waitFor(() => {
      expect(within(tablist).getByRole("tab", { name: "工作台" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
  });

  it("关闭标签时草稿阻塞会保留标签（SEC-02C）", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    const tab = await within(tablist).findByRole("tab", { name: /职位描述/ });
    draftRegistry.register("jd:abc", async () => ({ status: "blocked", message: "草稿未能保存" }));

    fireEvent.click(within(tab).getByRole("button", { name: /关闭/ }));

    expect(await screen.findByRole("dialog", { name: "草稿尚未保存" })).toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: /职位描述/ })).toBeInTheDocument();
  });

  it("Ctrl+K 打开命令面板，Esc 关闭", async () => {
    renderAt("/dashboard");
    await screen.findByRole("tablist");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "搜索或跳转" });
    expect(within(dialog).getByRole("searchbox")).toBeInTheDocument();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "搜索或跳转" })).toBeNull());
  });

  it("Ctrl+2 激活第二个标签", async () => {
    renderAt("/resume/abc");
    let tablist = await screen.findByRole("tablist");
    await within(tablist).findByRole("tab", { name: /简历/ });
    fireEvent.click(within(tablist).getByRole("tab", { name: "工作台" }));
    await waitFor(() =>
      expect(within(tablist).getByRole("tab", { name: "工作台" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );

    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    await waitFor(() =>
      expect(within(tablist).getByRole("tab", { name: /简历/ })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
  });

  it("关闭对象标签进入最近关闭并可恢复", async () => {
    renderAt("/jd/abc");
    const tablist = await screen.findByRole("tablist");
    const tab = await within(tablist).findByRole("tab", { name: /职位描述/ });
    fireEvent.click(within(tab).getByRole("button", { name: /关闭/ }));

    await waitFor(() => {
      expect(within(tablist).getAllByRole("tab")).toHaveLength(1);
    });

    fireEvent.keyDown(window, { key: "T", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
    });
  });
});

describe("AppShell persistence", () => {
  it("重启后从 sessionStorage 恢复标签", async () => {
    sessionStorage.setItem(
      "mjb.workspace-session",
      JSON.stringify({
        version: 1,
        tabs: [
          {
            id: "resume:abc",
            kind: "resume",
            entityId: "abc",
            title: "恢复来的简历",
            route: "/resume/abc",
            pinned: false,
          },
        ],
        activeView: { type: "tab", tabId: "resume:abc" },
        closed: [],
      }),
    );
    renderAt("/dashboard");
    const tablist = await screen.findByRole("tablist");
    const restored = await within(tablist).findByRole("tab", { name: /恢复来的简历/ });
    expect(restored).toHaveAttribute("aria-selected", "true");
  });

  it("损坏的会话恢复为 home 并提示，原数据保留", async () => {
    sessionStorage.setItem("mjb.workspace-session", "{broken");
    renderAt("/dashboard");
    const tablist = await screen.findByRole("tablist");
    await waitFor(() => {
      expect(within(tablist).getAllByRole("tab")).toHaveLength(1);
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("工作区数据已损坏");
    expect(sessionStorage.getItem("mjb.workspace-session")).toBe("{broken");
  });

  it("home 不可关闭：关闭 home 后标签仍在", async () => {
    renderAt("/dashboard");
    const tablist = await screen.findByRole("tablist");
    const home = within(tablist).getByRole("tab", { name: "工作台" });
    fireEvent.keyDown(home, { key: "Delete" });
    expect(within(tablist).getByRole("tab", { name: "工作台" })).toBeInTheDocument();
  });
});

describe("AppShell renders a single shell", () => {
  it("只挂载一个 AppShell", async () => {
    const { container } = renderAt("/dashboard");
    await screen.findByRole("navigation", { name: "主导航" });
    expect(container.querySelectorAll(".mjb-shell")).toHaveLength(1);
    expect(container.querySelectorAll(".mjb-chrome")).toHaveLength(1);
    expect(container.querySelectorAll(".mjb-sidebar")).toHaveLength(1);
  });

  it("AppShell 可直接渲染并保持结构", async () => {
    const memoryRouter = createMemoryRouter(
      [{ path: "/", element: <AppShell />, children: [{ path: "dashboard", element: <p>内容</p> }] }],
      { initialEntries: ["/dashboard"] },
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <ToastProvider>
            <RouterProvider router={memoryRouter} />
          </ToastProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("内容")).toBeInTheDocument();
  });
});