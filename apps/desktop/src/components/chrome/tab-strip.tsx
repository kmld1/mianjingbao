import { Fragment, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { LayoutGrid } from "lucide-react";
import type { ActiveView, WorkspaceTab } from "@mianjingbao/contracts";
import { useI18n } from "@/i18n";
import { cx } from "@/components/ui/utils";

const TAB_SLOT_WIDTH = 122;
const MIN_SLOTS = 2;

export interface TabStripProps {
  tabs: WorkspaceTab[];
  activeView: ActiveView;
  context?: string;
  onActivateHome: () => void;
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onContextMenu: (tabId: string | null, x: number, y: number) => void;
  onMoveTab: (from: number, to: number) => void;
  onOpenOverflow: (x: number, y: number) => void;
}

/**
 * 工作区标签条：`tablist` + roving tabindex。
 * Home 固定在最左且不可关闭；对象标签可拖动排序、中键关闭。
 * 本元素不使用 `data-tauri-drag-region`，因此拖动标签不会拖动窗口。
 */
export function TabStrip({
  tabs,
  activeView,
  context,
  onActivateHome,
  onActivateTab,
  onCloseTab,
  onContextMenu,
  onMoveTab,
  onOpenOverflow,
}: TabStripProps) {
  const { t } = useI18n();
  const stripRef = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(Number.POSITIVE_INFINITY);
  const dragIndex = useRef<number | null>(null);

  useEffect(() => {
    const element = stripRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      setCapacity(Math.max(MIN_SLOTS, Math.floor(width / TAB_SLOT_WIDTH)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const activeTabId = activeView.type === "tab" ? activeView.tabId : null;
  const all = [
    { key: "home", home: true as const },
    ...tabs.map((tab) => ({ key: tab.id, home: false as const, tab })),
  ];
  const activeIndex = Math.max(
    0,
    all.findIndex((entry) => (entry.home ? activeView.type === "home" : entry.key === activeTabId)),
  );
  const showOverflow = all.length > capacity;
  const visibleCount = showOverflow ? Math.max(1, capacity - 1) : all.length;
  const start = Math.max(0, Math.min(activeIndex, all.length - visibleCount));
  const visible = all.slice(start, start + visibleCount);
  const focusKey = visible.find((entry) => entry.home ? activeView.type === "home" : entry.key === activeTabId)?.key
    ?? visible[0]?.key;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      stripRef.current?.querySelectorAll<HTMLButtonElement>("[role='tab']") ?? [],
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      buttons[(index + 1) % buttons.length]?.focus();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  };

  const handleDrop = (event: DragEvent, targetIndex: number) => {
    event.preventDefault();
    const from = dragIndex.current;
    dragIndex.current = null;
    if (from === null || from === targetIndex) return;
    onMoveTab(from, targetIndex);
  };

  return (
    <div ref={stripRef} className="mjb-tabstrip">
      <div className="mjb-tabstrip" role="tablist" aria-label={t("chrome.openTab")} onKeyDown={handleKeyDown}>
        {visible.map((entry) => {
          if (entry.home) {
            const selected = activeView.type === "home";
            return (
              <Fragment key="home">
                <button
                  type="button"
                  role="tab"
                  className={cx("mjb-tab", "mjb-tab-home")}
                  aria-label={t("tabs.home")}
                  title={t("tabs.home")}
                  aria-selected={selected}
                  tabIndex={focusKey === entry.key ? 0 : -1}
                  onClick={onActivateHome}
                  onContextMenu={(event: MouseEvent) => {
                    event.preventDefault();
                    onContextMenu(null, event.clientX, event.clientY);
                  }}
                >
                  <LayoutGrid size={14} strokeWidth={1.65} aria-hidden />
                </button>
                {context && <span className="mjb-chrome-location" title={context} aria-hidden data-tauri-drag-region>{context}</span>}
              </Fragment>
            );
          }

          const tab = entry.tab;
          const index = tabs.findIndex((item) => item.id === tab.id);
          const selected = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              className="mjb-tab"
              role="tab"
              aria-selected={selected}
              tabIndex={focusKey === entry.key ? 0 : -1}
              title={tab.title}
              draggable
              onDragStart={() => {
                dragIndex.current = index;
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => handleDrop(event, index)}
              onClick={() => onActivateTab(tab.id)}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                onContextMenu(tab.id, event.clientX, event.clientY);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onActivateTab(tab.id);
                }
              }}
            >
              {tab.pinned && (
                <span className="mjb-tab-pin" aria-hidden>
                  ●
                </span>
              )}
              <span className="mjb-tab-label">{tab.title}</span>
              <button
                type="button"
                className="mjb-tab-close"
                aria-label={`${t("tabs.close")} ${tab.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      {showOverflow && (
        <button
          type="button"
          className="mjb-chrome-icon-button"
          aria-label={t("tabs.overflow")}
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            onOpenOverflow(rect.left, rect.bottom + 4);
          }}
        >
          …
        </button>
      )}
    </div>
  );
}
