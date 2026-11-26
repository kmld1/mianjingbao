import type { ReactNode } from "react";

/** 32px 控件的横向操作区；自动换行，键盘顺序即视觉顺序。 */
export function CommandBar({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="mjb-ui-command-bar" role="group" aria-label={label}>
      {children}
    </div>
  );
}