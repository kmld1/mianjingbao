import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "@/i18n";

export type PaletteGroup = "workspace" | "pages" | "actions";

export interface PaletteAction {
  id: string;
  label: string;
  group: PaletteGroup;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: PaletteAction[];
}

const GROUP_ORDER: PaletteGroup[] = ["workspace", "pages", "actions"];

/**
 * 命令面板（Ctrl/Cmd+K）。只列出应用内页面、已打开标签与动作；
 * 不显示 URL，不伪造业务结果。无结果时给出一个可执行动作。
 */
export function CommandPalette({ open, onClose, actions }: CommandPaletteProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? actions.filter((action) => action.label.toLowerCase().includes(needle))
      : actions;
    return [...filtered].sort(
      (a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group),
    );
  }, [actions, query]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setQuery("");
      setActiveIndex(0);
      dialog.showModal();
      inputRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => dialog.removeEventListener("cancel", handleCancel);
  }, [onClose]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (results.length === 0 ? 0 : (index + 1) % results.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) =>
        results.length === 0 ? 0 : (index - 1 + results.length) % results.length,
      );
    } else if (event.key === "Enter") {
      const action = results[activeIndex];
      if (!action) return;
      event.preventDefault();
      action.run();
      onClose();
    }
  };

  let lastGroup: PaletteGroup | null = null;

  return (
    <dialog
      ref={dialogRef}
      className="mjb-palette-dialog"
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
    >
      <h2 id={titleId} className="mjb-ui-visually-hidden">
        {t("palette.title")}
      </h2>
      <input
        ref={inputRef}
        className="mjb-palette-search"
        type="search"
        value={query}
        placeholder={t("palette.placeholder")}
        aria-label={t("palette.title")}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul className="mjb-palette-results">
        {results.length === 0 && (
          <li className="mjb-palette-empty">
            <p style={{ margin: 0 }}>{t("palette.noResults")}</p>
            <p style={{ margin: 0 }}>{t("palette.noResultsHint")}</p>
          </li>
        )}
        {results.map((action, index) => {
          const header = action.group !== lastGroup ? action.group : null;
          lastGroup = action.group;
          return (
            <li key={action.id}>
              {header && (
                <div className="mjb-palette-group">
                  {header === "workspace"
                    ? t("palette.groupWorkspace")
                    : header === "pages"
                      ? t("palette.groupPages")
                      : t("palette.groupActions")}
                </div>
              )}
              <button
                type="button"
                className="mjb-palette-item"
                data-active={index === activeIndex || undefined}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => {
                  action.run();
                  onClose();
                }}
              >
                {action.label}
              </button>
            </li>
          );
        })}
      </ul>
    </dialog>
  );
}