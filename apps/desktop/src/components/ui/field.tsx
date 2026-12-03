import { createContext, useContext, useId, type ReactNode } from "react";

interface FieldContextValue {
  controlId: string;
  describedBy?: string;
  invalid: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
  id?: string;
  wide?: boolean;
  children: ReactNode;
}

/**
 * 表单字段容器：label 与控件通过 `htmlFor/id` 关联，错误用 `aria-invalid` +
 * `aria-describedby`，不只靠颜色。
 */
export function Field({ label, hint, error, id, wide, children }: FieldProps) {
  const generated = useId();
  const controlId = id ?? `field-${generated}`;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="mjb-ui-field" data-wide={wide || undefined}>
      <label className="mjb-ui-field-label" htmlFor={controlId}>
        {label}
      </label>
      <FieldContext.Provider value={{ controlId, describedBy, invalid: Boolean(error) }}>
        {children}
      </FieldContext.Provider>
      {hint && (
        <p id={hintId} className="mjb-ui-field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mjb-ui-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext);
}
