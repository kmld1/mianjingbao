import type { ReactNode } from "react";
import { InlineStatus, type InlineStatusKind } from "./inline-status";

export interface SettingsSectionProps {
  id?: string;
  title: string;
  description?: string;
  status?: InlineStatusKind;
  statusMessage?: string;
  children: ReactNode;
}

/** 设置分组：标题 + 分组级保存状态 + 1px 顶边；不使用卡片/阴影。 */
export function SettingsSection({
  id,
  title,
  description,
  status,
  statusMessage,
  children,
}: SettingsSectionProps) {
  return (
    <section id={id} className="mjb-ui-settings-section" aria-label={title}>
      <div className="mjb-ui-settings-section-header">
        <div>
          <h2 className="mjb-ui-settings-section-title">{title}</h2>
          {description && <p className="mjb-ui-settings-row-description">{description}</p>}
        </div>
        {status && <InlineStatus status={status} message={statusMessage} />}
      </div>
      {children}
    </section>
  );
}
