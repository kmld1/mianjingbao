import { cx } from "./utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  label: string;
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * 互斥选项（主题、语言、筛选）。选中态用 `--mjb-sidebar-accent` 背景，
 * **不使用实心主按钮**（DESIGN_SYSTEM §8.3）。
 */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div role="group" aria-label={label} className={cx("mjb-ui-segmented", className)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="mjb-ui-segmented-option"
          aria-pressed={value === option.value}
          disabled={disabled || option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}