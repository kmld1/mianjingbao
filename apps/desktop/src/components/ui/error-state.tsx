import type { ReactNode } from "react";
import { useOptionalI18n } from "@/i18n";
import { Button } from "./button";

export interface ErrorFeedbackProps {
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  /** 追加说明（例如“原数据未被修改”）。不得包含路径或密钥。 */
  children?: ReactNode;
}

/** 可操作错误：`role="alert"`、文字说明、重试入口。 */
export function ErrorFeedback({
  title,
  message,
  onRetry,
  retryLabel,
  children,
}: ErrorFeedbackProps) {
  const { t } = useOptionalI18n();
  return (
    <div className="mjb-ui-empty" data-tone="danger" role="alert">
      <h2 className="mjb-ui-empty-title">{title}</h2>
      <p className="mjb-ui-empty-description">{message}</p>
      {children}
      {onRetry && (
        <div className="mjb-ui-empty-action">
          <Button variant="secondary" onClick={onRetry}>
            {retryLabel ?? t("common.retry")}
          </Button>
        </div>
      )}
    </div>
  );
}
