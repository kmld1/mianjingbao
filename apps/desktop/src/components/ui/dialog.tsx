import { useEffect, useId, useRef, type ReactNode } from "react";
import { cx } from "./utils";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  /** 危险操作把说明区域标记为 `danger`，必须写明后果。 */
  tone?: "default" | "danger";
  className?: string;
}

/**
 * 基于原生 `<dialog>` + `showModal()`：
 * 焦点陷阱、Esc 关闭、关闭后焦点恢复到原元素均由浏览器保证。
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  tone = "default",
  className,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    element.addEventListener("cancel", handleCancel);
    return () => element.removeEventListener("cancel", handleCancel);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      className={cx("mjb-ui-dialog", className)}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      data-tone={tone}
    >
      <div className="mjb-ui-dialog-header">
        <h2 id={titleId} className="mjb-ui-dialog-title">
          {title}
        </h2>
      </div>
      <div className="mjb-ui-dialog-body">
        {description && <p id={descriptionId}>{description}</p>}
        {children}
      </div>
      {footer && <div className="mjb-ui-dialog-footer">{footer}</div>}
    </dialog>
  );
}