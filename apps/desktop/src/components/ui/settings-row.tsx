import type { ReactNode } from "react";

export interface SettingsRowProps {
  label: string;
  description?: string;
  /** 右侧控件；窄窗自动堆叠到下一行。 */
  children: ReactNode;
  htmlFor?: string;
}

/** 设置行：标签左、控件右、48px、1px 分隔、窄窗堆叠。 */
export function SettingsRow({ label, description, children, htmlFor }: SettingsRowProps) {
  return (
    <div className="mjb-ui-settings-row">
      <div className="mjb-ui-settings-row-main">
        <label className="mjb-ui-settings-row-label" htmlFor={htmlFor}>
          {label}
        </label>
        {description && <p className="mjb-ui-settings-row-description">{description}</p>}
      </div>
      <div className="mjb-ui-settings-row-control">{children}</div>
    </div>
  );
}