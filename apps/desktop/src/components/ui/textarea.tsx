import { forwardRef, type TextareaHTMLAttributes } from "react";
import { useFieldContext } from "./field";
import { cx } from "./utils";

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

/** 多行输入：与 Field 共享 label/错误描述，保留原生键盘与缩放行为。 */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, id, ...rest },
  ref,
) {
  const field = useFieldContext();
  return (
    <textarea
      {...rest}
      ref={ref}
      id={id ?? field?.controlId}
      className={cx("mjb-ui-textarea", className)}
      aria-invalid={rest["aria-invalid"] ?? (field?.invalid || undefined)}
      aria-describedby={rest["aria-describedby"] ?? field?.describedBy}
    />
  );
});