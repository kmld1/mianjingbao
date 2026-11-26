import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
}

/** 页面唯一页头：24px 标题 / 13px 说明 / 右侧操作。窄窗自动换行。 */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="mjb-page-heading">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="mjb-chrome-actions">{actions}</div>}
    </header>
  );
}