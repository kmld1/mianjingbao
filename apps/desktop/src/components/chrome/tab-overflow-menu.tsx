import { useEffect, useRef } from "react";
import type { WorkspaceTab } from "@mianjingbao/contracts";
import { useI18n } from "@/i18n";

export interface TabOverflowMenuProps {
  x: number;
  y: number;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onTogglePin: (tabId: string) => void;
  onDismiss: () => void;
}

/**
 * 溢出菜单：列出全部对象标签，当前项高亮，每项可激活/固定/关闭。
 * 打开时焦点进入第一项，Esc 关闭。
 */
export function TabOverflowMenu({
  x,
  y,
  tabs,
  activeTabId,
  onActivate,
  onClose,
  onTogglePin,
  onDismiss,
}: TabOverflowMenuProps) {
  const { t } = useI18n();
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    listRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!listRef.current?.contains(event.target as Node)) onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onDismiss]);

  return (
    <div style={{ position: "fixed", insetInlineStart: x, insetBlockStart: y }}>
      <ul ref={listRef} className="mjb-tab-menu" aria-label={t("tabs.overflow")} role="menu">
        {tabs.map((tab) => (
          <li key={tab.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              role="menuitem"
              className="mjb-ui-dropdown-item"
              data-active={tab.id === activeTabId || undefined}
              onClick={() => onActivate(tab.id)}
            >
              <span className="mjb-tab-label">{tab.title}</span>
            </button>
            <button
              type="button"
              className="mjb-chrome-icon-button"
              aria-label={tab.pinned ? t("tabs.unpin") : t("tabs.pin")}
              aria-pressed={tab.pinned}
              onClick={() => onTogglePin(tab.id)}
            >
              ●
            </button>
            <button
              type="button"
              className="mjb-chrome-icon-button"
              aria-label={`${t("tabs.close")} ${tab.title}`}
              onClick={() => onClose(tab.id)}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}