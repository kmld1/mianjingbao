import { forwardRef, type InputHTMLAttributes, type SelectHTMLAttributes } from "react";
import { useFieldContext } from "./field";
import { cx } from "./utils";

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, id, ...rest },
  ref,
) {
  const field = useFieldContext();
  return (
    <input
      {...rest}
      ref={ref}
      id={id ?? field?.controlId}
      className={cx("mjb-ui-input", className)}
      aria-invalid={rest["aria-invalid"] ?? (field?.invalid || undefined)}
      aria-describedby={rest["aria-describedby"] ?? field?.describedBy}
    />
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  options: { value: string; label: string; disabled?: boolean }[];
}

/** 原生 select：保留系统键盘行为与 Esc/方向键语义。 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, id, options, ...rest },
  ref,
) {
  const field = useFieldContext();
  return (
    <select
      {...rest}
      ref={ref}
      id={id ?? field?.controlId}
      className={cx("mjb-ui-select", className)}
      aria-invalid={rest["aria-invalid"] ?? (field?.invalid || undefined)}
      aria-describedby={rest["aria-describedby"] ?? field?.describedBy}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </select>
  );
});