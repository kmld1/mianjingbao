import type { ReactNode } from "react";

export interface EmptyStateProps {
  title: string;
  description: string;
  /** 一个主行动；不填样例数据、不造假统计。 */
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="mjb-ui-empty">
      <h2 className="mjb-ui-empty-title">{title}</h2>
      <p className="mjb-ui-empty-description">{description}</p>
      {action && <div className="mjb-ui-empty-action">{action}</div>}
    </div>
  );
}