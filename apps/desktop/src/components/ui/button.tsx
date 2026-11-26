import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useOptionalI18n } from "@/i18n";
import { cx } from "./utils";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "link";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** 加载态下给屏幕阅读器的文字；默认使用当前语言“处理中”。 */
  loadingLabel?: string;
  leadingIcon?: ReactNode;
}

/**
 * 统一按钮。一个视图最多一个 `primary`。
 * `loading` 时禁用并标记 `aria-busy`，不隐藏原文案（避免布局跳动）。
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    loadingLabel,
    leadingIcon,
    disabled,
    children,
    className,
    type = "button",
    ...rest
  },
  ref,
) {
  const { t } = useOptionalI18n();
  const loadingText = loadingLabel ?? t("common.processing");
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cx("mjb-ui-button", className)}
      data-variant={variant}
      data-size={size}
      data-loading={loading || undefined}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <span className="mjb-ui-spinner" aria-hidden /> : leadingIcon}
      <span>{children}</span>
      {loading && <span className="mjb-ui-visually-hidden">{loadingText}</span>}
    </button>
  );
});