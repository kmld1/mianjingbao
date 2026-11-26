import { useOptionalI18n } from "@/i18n";

export type InlineStatusKind = "idle" | "saving" | "saved" | "failed";

export interface InlineStatusProps {
  status: InlineStatusKind;
  /** 失败时的具体原因；其他状态可省略，使用默认文案。 */
  message?: string;
  idleLabel?: string;
}

const LABEL_KEYS: Record<InlineStatusKind, string> = {
  idle: "common.statusIdle",
  saving: "common.statusSaving",
  saved: "common.statusSaved",
  failed: "common.statusFailed",
};

const TONE: Record<InlineStatusKind, "muted" | "success" | "danger"> = {
  idle: "muted",
  saving: "muted",
  saved: "success",
  failed: "danger",
};

/**
 * 行内保存状态。四态都有文字，不只靠颜色；失败时 `role="alert"`，
 * 其他状态 `role="status"`。
 */
export function InlineStatus({ status, message, idleLabel }: InlineStatusProps) {
  const { t } = useOptionalI18n();
  const label =
    status === "idle" && idleLabel ? idleLabel : (message ?? t(LABEL_KEYS[status]));
  return (
    <span
      className="mjb-ui-inline-status"
      data-tone={TONE[status]}
      data-status={status}
      {...(status === "failed" ? { role: "alert" } : { role: "status" })}
    >
      {label}
    </span>
  );
}