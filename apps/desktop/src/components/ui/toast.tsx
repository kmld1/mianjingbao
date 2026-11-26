import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useOptionalI18n } from "@/i18n";

export type ToastTone = "default" | "success" | "danger";

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  /** 可操作入口（例如“重试”）；错误不应只有 Toast。 */
  actionLabel?: string;
  onAction?: () => void;
  /** 0 表示不自动消失。 */
  durationMs?: number;
}

interface ToastRecord extends ToastInput {
  id: number;
}

interface ToastApi {
  push: (toast: ToastInput) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
const MAX_TOASTS = 3;

function ToastItem({ toast, onDismiss }: { toast: ToastRecord; onDismiss: (id: number) => void }) {
  const { t } = useOptionalI18n();
  const [paused, setPaused] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const duration = toast.durationMs ?? 6000;

  useEffect(() => {
    if (duration === 0 || paused) return;
    timer.current = setTimeout(() => onDismiss(toast.id), duration);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [duration, paused, toast.id, onDismiss]);

  return (
    <div
      className="mjb-ui-toast"
      data-tone={toast.tone ?? "default"}
      role={toast.tone === "danger" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <span>{toast.message}</span>
      <span className="mjb-chrome-actions">
        {toast.actionLabel && (
          <button
            type="button"
            className="mjb-ui-button"
            data-variant="link"
            data-size="sm"
            onClick={() => {
              toast.onAction?.();
              onDismiss(toast.id);
            }}
          >
            {toast.actionLabel}
          </button>
        )}
        <button
          type="button"
          className="mjb-chrome-icon-button"
          aria-label={t("common.closeNotification")}
          onClick={() => onDismiss(toast.id)}
        >
          ×
        </button>
      </span>
    </div>
  );
}

/** 全局 Toast：最多 3 条、`aria-live="polite"`、悬停暂停自动消失。 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const sequence = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback((toast: ToastInput) => {
    sequence.current += 1;
    const record: ToastRecord = { ...toast, id: sequence.current };
    setToasts((current) => [...current, record].slice(-MAX_TOASTS));
  }, []);

  const api = useMemo<ToastApi>(() => ({ push, dismiss }), [push, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="mjb-ui-toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside ToastProvider");
  return api;
}