import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createDefaultSession } from "@mianjingbao/contracts";
import { I18nProvider } from "@/i18n";
import { ThemeProvider } from "@/theme/theme-context";
import { ToastProvider } from "@/components/ui/toast";
import { router } from "./router";
import { workspaceSessionStore } from "./workspace-session";

/**
 * 高版本 Workspace Session 只读保护（SEC-01 / OAP-08）。
 *
 * 单独一个测试文件：`workspaceSessionStore` 是模块级单例，一旦读到高版本
 * 会话就会保持只读，避免影响其它启动恢复用例。
 */

const box = vi.hoisted(() => ({
  writes: [] as unknown[],
}));

vi.mock("@/services/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/ipc")>();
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
      getLocale: async () => ({ locale: "zh-CN" }),
      setLocale: async (locale: string) => ({ locale }),
      getWindowLayout: async () => ({ sidebarCollapsed: false, width: 1280, height: 860 }),
      setWindowLayout: async (layout: unknown) => layout,
      pendingWindowClose: async () => null,
      getWorkspaceSession: async () => ({
        session: createDefaultSession(),
        status: "recovered_unsupported_version",
        readOnly: true,
      }),
      setWorkspaceSession: async (session: unknown) => {
        box.writes.push(session);
        return session;
      },
    },
  };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));

beforeEach(() => {
  box.writes.length = 0;
});

afterEach(() => {
  cleanup();
});

function renderApp(path: string) {
  const memoryRouter = createMemoryRouter(router.routes, { initialEntries: [path] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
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
  return { router: memoryRouter, unmount: view.unmount };
}

describe("高版本 Workspace Session", () => {
  it("进入只读：显示提示，导航后也不写回", async () => {
    const { router: appRouter } = renderApp("/");
    await screen.findByRole("tablist");

    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/dashboard"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "工作区数据来自更高版本的应用，已切换为只读",
    );
    expect(workspaceSessionStore.isReadOnly).toBe(true);

    fireEvent.click(screen.getAllByRole("link", { name: "历史" })[0]!);
    await waitFor(() => expect(appRouter.state.location.pathname).toBe("/history"));
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(box.writes).toEqual([]);
  });
});