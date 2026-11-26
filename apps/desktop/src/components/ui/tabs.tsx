import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface PageTab {
  id: string;
  label: string;
  disabled?: boolean;
}

export interface TabsProps {
  label: string;
  tabs: PageTab[];
  activeId: string;
  onChange: (id: string) => void;
  children?: ReactNode;
}

/**
 * 页面内视图切换（成长三视图、设置子页等）。**不是**工作区标签：
 * 不进入 Workspace Session，也不占对象标签名额。
 */
export function Tabs({ label, tabs, activeId, onChange, children }: TabsProps) {
  const listRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? [],
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (next: number) => {
      const target = buttons[(next + buttons.length) % buttons.length];
      target?.focus();
      target?.click();
    };
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusAt(index + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusAt(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusAt(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusAt(buttons.length - 1);
    }
  };

  return (
    <div>
      <div ref={listRef} className="mjb-ui-tabs" role="tablist" aria-label={label} onKeyDown={handleKeyDown}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            className="mjb-ui-tab"
            aria-selected={tab.id === activeId}
            aria-controls={`panel-${tab.id}`}
            tabIndex={tab.id === activeId ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${activeId}`} aria-labelledby={`tab-${activeId}`}>
        {children}
      </div>
    </div>
  );
}