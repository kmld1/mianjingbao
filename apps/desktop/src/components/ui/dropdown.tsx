import { useEffect, useRef, type KeyboardEvent } from "react";

export interface DropdownItem {
  id: string;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
}

export interface DropdownProps {
  open: boolean;
  x: number;
  y: number;
  label: string;
  items: DropdownItem[];
  onSelect: (id: string) => void;
  onClose: () => void;
}

/**
 * 浮层菜单（右键菜单 / 溢出菜单）。
 * Esc 关闭、点击外部关闭、打开时焦点进入第一项、方向键在项间移动。
 */
export function Dropdown({ open, x, y, label, items, onSelect, onClose }: DropdownProps) {
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    const first = listRef.current?.querySelector<HTMLButtonElement>("button:not([disabled])");
    first?.focus();

    const onPointerDown = (event: PointerEvent) => {
      if (!listRef.current?.parentElement?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? [],
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      buttons[(index + 1) % buttons.length]?.focus();
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
    }
    if (event.key === "Home") {
      event.preventDefault();
      buttons[0]?.focus();
    }
    if (event.key === "End") {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  };

  return (
    <div style={{ position: "fixed", insetInlineStart: x, insetBlockStart: y }}>
      <ul ref={listRef} className="mjb-ui-dropdown" aria-label={label} onKeyDown={handleKeyDown}>
        {items.map((item) => (
          <li key={item.id}>
            {item.separatorBefore && <hr className="mjb-ui-dropdown-separator" />}
            <button
              type="button"
              className="mjb-ui-dropdown-item"
              data-danger={item.danger || undefined}
              disabled={item.disabled}
              onClick={() => {
                onSelect(item.id);
                onClose();
              }}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}