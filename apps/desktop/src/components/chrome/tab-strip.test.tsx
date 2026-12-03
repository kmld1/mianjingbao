import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDefaultSession } from "@mianjingbao/contracts";
import { I18nProvider } from "@/i18n";
import { createObjectTab, openTab } from "@/app/tab-store";
import { TabStrip } from "./tab-strip";

afterEach(cleanup);

function session() {
  let value = openTab(createDefaultSession(), createObjectTab("resume", "abc", "简历 A")).session;
  value = openTab(value, createObjectTab("jd", "def", "职位 B")).session;
  return value;
}

function renderStrip(overrides: Partial<Parameters<typeof TabStrip>[0]> = {}) {
  const current = session();
  const props = {
    tabs: current.tabs,
    activeView: { type: "tab" as const, tabId: "resume:abc" },
    onActivateHome: vi.fn(),
    onActivateTab: vi.fn(),
    onCloseTab: vi.fn(),
    onContextMenu: vi.fn(),
    onMoveTab: vi.fn(),
    onOpenOverflow: vi.fn(),
    ...overrides,
  };
  render(
    <I18nProvider>
      <TabStrip {...props} />
    </I18nProvider>,
  );
  return props;
}

describe("TabStrip", () => {
  it("home 是第一个标签且没有关闭按钮", () => {
    renderStrip();
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toHaveAccessibleName("工作台");
    expect(within(tabs[0]).queryByRole("button")).toBeNull();
  });

  it("对象标签的关闭按钮带 16px 尺寸类与含标题的 aria-label", () => {
    renderStrip();
    const close = screen.getByRole("button", { name: "关闭 简历 A" });
    expect(close).toHaveClass("mjb-tab-close");
  });

  it("点击标签触发激活，中键关闭", () => {
    const props = renderStrip();
    fireEvent.click(screen.getByRole("tab", { name: /职位 B/ }));
    expect(props.onActivateTab).toHaveBeenCalledWith("jd:def");

    fireEvent(
      screen.getByRole("tab", { name: /简历 A/ }),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(props.onCloseTab).toHaveBeenCalledWith("resume:abc");
  });

  it("当前标签 aria-selected=true，其余为 false", () => {
    renderStrip();
    expect(screen.getByRole("tab", { name: /简历 A/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /职位 B/ })).toHaveAttribute("aria-selected", "false");
  });

  it("容器宽度不足时出现溢出入口，并列出全部标签", async () => {
    const originalObserver = globalThis.ResizeObserver;
    const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 300,
    });
    class StubObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        this.callback([{ contentRect: { width: 300 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
        void element;
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = StubObserver as unknown as typeof ResizeObserver;

    try {
      const props = renderStrip();
      const overflow = await screen.findByRole("button", { name: "更多标签" });
      fireEvent.click(overflow);
      expect(props.onOpenOverflow).toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = originalObserver;
      if (originalClientWidth) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
      } else {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
      }
    }
  });

  it("标签条不使用 data-tauri-drag-region，避免拖动标签时移动窗口", () => {
    const { container } = render(
      <I18nProvider>
        <TabStrip
          tabs={session().tabs}
          activeView={{ type: "home" }}
          onActivateHome={vi.fn()}
          onActivateTab={vi.fn()}
          onCloseTab={vi.fn()}
          onContextMenu={vi.fn()}
          onMoveTab={vi.fn()}
          onOpenOverflow={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector("[data-tauri-drag-region]")).toBeNull();
  });

  it("方向键在标签间移动焦点", () => {
    renderStrip();
    const first = screen.getByRole("tab", { name: "工作台" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /简历 A/ }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /职位 B/ }));
  });
});
