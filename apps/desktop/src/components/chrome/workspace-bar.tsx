import { PanelLeft, Search, Pin } from "lucide-react";
import type { ActiveView, WorkspaceTab } from "@mianjingbao/contracts";
import { useI18n } from "@/i18n";
import { TabStrip } from "./tab-strip";

export interface WorkspaceBarProps {
  collapsed: boolean;
  toggleDisabled: boolean;
  onToggleSidebar: () => void;
  tabs: WorkspaceTab[];
  activeView: ActiveView;
  onActivateHome: () => void;
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onTabContextMenu: (tabId: string | null, x: number, y: number) => void;
  onMoveTab: (from: number, to: number) => void;
  onOpenOverflow: (x: number, y: number) => void;
  onOpenPalette: () => void;
  onOpenPinMenu: (x: number, y: number) => void;
}

/**
 * 40px 工作区栏：侧栏段（品牌 + 收起按钮）+ 标签条 + 搜索/固定入口。
 * 品牌只在这里出现一次；侧栏不重复品牌；下方不加贯穿全宽装饰边线。
 * 拖动区只覆盖空白区域，按钮、标签、输入不触发窗口拖动。
 */
export function WorkspaceBar({
  collapsed,
  toggleDisabled,
  onToggleSidebar,
  tabs,
  activeView,
  onActivateHome,
  onActivateTab,
  onCloseTab,
  onTabContextMenu,
  onMoveTab,
  onOpenOverflow,
  onOpenPalette,
  onOpenPinMenu,
}: WorkspaceBarProps) {
  const { t } = useI18n();

  return (
    <header className="mjb-chrome" data-tauri-drag-region>
      <div className="mjb-chrome-sidebar" data-tauri-drag-region>
        <button
          type="button"
          className="mjb-chrome-icon-button"
          onClick={onToggleSidebar}
          aria-label={t("nav.toggleSidebar")}
          aria-pressed={collapsed}
          disabled={toggleDisabled}
        >
          <PanelLeft size={16} aria-hidden />
        </button>
        <span className="mjb-chrome-brand" data-tauri-drag-region>
          {t("app.name")}
        </span>
      </div>
      <div className="mjb-chrome-main" data-tauri-drag-region>
        <TabStrip
          tabs={tabs}
          activeView={activeView}
          onActivateHome={onActivateHome}
          onActivateTab={onActivateTab}
          onCloseTab={onCloseTab}
          onContextMenu={onTabContextMenu}
          onMoveTab={onMoveTab}
          onOpenOverflow={onOpenOverflow}
        />
        <div className="mjb-chrome-actions">
          <button
            type="button"
            className="mjb-chrome-icon-button"
            onClick={onOpenPalette}
            aria-label={t("chrome.search")}
            title={`${t("chrome.search")} (Ctrl+K)`}
          >
            <Search size={15} aria-hidden />
          </button>
          <button
            type="button"
            className="mjb-chrome-icon-button"
            aria-label={t("chrome.pin")}
            aria-haspopup="menu"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenPinMenu(rect.right - 180, rect.bottom + 4);
            }}
          >
            <Pin size={15} aria-hidden />
          </button>
        </div>
      </div>
    </header>
  );
}
