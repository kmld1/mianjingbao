import { useEffect, useId, type ReactNode } from "react";
import { useOptionalI18n } from "@/i18n";
import { cx } from "./utils";

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}

/** 右侧抽屉：用于筛选/详情等次要内容，不替代页面主结构。 */
export function Sheet({ open, onClose, title, children, className }: SheetProps) {
  const { t } = useOptionalI18n();
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside
      className={cx("mjb-ui-sheet", className)}
      role="region"
      aria-labelledby={titleId}
    >
      <header className="mjb-ui-sheet-header">
        <h2 id={titleId} className="mjb-ui-dialog-title">
          {title}
        </h2>
        <button type="button" className="mjb-ui-button" data-variant="ghost" data-size="sm" onClick={onClose}>
          {t("common.close")}
        </button>
      </header>
      <div className="mjb-ui-sheet-body">{children}</div>
    </aside>
  );
}