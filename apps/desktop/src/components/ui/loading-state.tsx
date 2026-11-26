import { useEffect, useState } from "react";
import { useOptionalI18n } from "@/i18n";

export interface LoadingStateProps {
  label?: string;
  /** 骨架延迟：>300ms 的加载才显示（DESIGN_SYSTEM §7）。 */
  delayMs?: number;
}

export function LoadingState({ label, delayMs = 300 }: LoadingStateProps) {
  const { t } = useOptionalI18n();
  const text = label ?? t("common.loading");
  const [visible, setVisible] = useState(delayMs === 0);

  useEffect(() => {
    if (delayMs === 0) return;
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);

  if (!visible) return null;

  return (
    <div role="status" aria-live="polite">
      <div className="mjb-ui-skeleton" style={{ height: 14, width: "40%" }} />
      <div className="mjb-ui-skeleton" style={{ height: 14, width: "70%", marginTop: 10 }} />
      <span className="mjb-ui-visually-hidden">{text}</span>
    </div>
  );
}