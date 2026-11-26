import type { ReactNode } from "react";

export interface ListItem {
  id: string;
  content: ReactNode;
  action?: ReactNode;
  current?: boolean;
}

/** 语义列表：`ul/li`；当前项 `aria-current`；动作可达。 */
export function List({ label, items }: { label: string; items: ListItem[] }) {
  return (
    <ul className="mjb-ui-list" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} className="mjb-ui-list-item" aria-current={item.current || undefined}>
          <div>{item.content}</div>
          {item.action}
        </li>
      ))}
    </ul>
  );
}