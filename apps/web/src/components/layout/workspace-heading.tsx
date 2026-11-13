import type { ReactNode } from "react";

export function WorkspaceHeading({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="workspace-heading">
      <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
      {actions && <div className="workspace-heading-actions">{actions}</div>}
    </header>
  );
}

export function WorkspaceEmpty({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="workspace-empty"><h2>{title}</h2><p>{description}</p>{action && <div className="workspace-empty-action">{action}</div>}</div>;
}
