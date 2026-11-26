import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ipc, isTauri } from "@/services/ipc";
import zhCN from "./messages/zh-CN.json";
import en from "./messages/en.json";

export type Locale = "zh-CN" | "en";

const MESSAGES: Record<Locale, Record<string, unknown>> = { "zh-CN": zhCN, en };
const STORAGE_KEY = "mjb.locale";

/** 最近一次渲染的语言；供非 React 的错误本地化使用。 */
let activeLocale: Locale = "zh-CN";

export function localizedErrorFor(
  locale: Locale,
  error: unknown,
  fallback: string,
): string {
  const messages = MESSAGES[locale] as Record<string, unknown>;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code) {
      const text = lookup(messages, `errors.code.${code}`);
      if (text) return text;
    }
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

export function localizedError(error: unknown, fallback: string): string {
  return localizedErrorFor(activeLocale, error, fallback);
}

type Messages = typeof zhCN;

function lookup(messages: Record<string, unknown>, path: string): string | undefined {
  const value = path.split(".").reduce<unknown>((acc, key) => {
    if (acc && typeof acc === "object" && key in acc) return (acc as Record<string, unknown>)[key];
    return undefined;
  }, messages);
  return typeof value === "string" ? value : undefined;
}

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => Promise<void>;
  t: (key: string) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

function readInitialLocale(): Locale {
  if (isTauri()) return "zh-CN";
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Browser preview can run without storage.
  }
  if (stored === "en" || stored === "zh-CN") return stored;
  const navLang = typeof navigator === "undefined" ? "" : navigator.language;
  return navLang.toLowerCase().startsWith("en") ? "en" : "zh-CN";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);
  activeLocale = locale;

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // 桌面运行时以 Rust 侧持久化值为准；失败时保留本地值（浏览器预览不报错）。
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    ipc.getLocale()
      .then((pref) => {
        if (!cancelled) setLocaleState(pref.locale);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const setLocale = useCallback(async (next: Locale) => {
    if (isTauri()) {
      const saved = await ipc.setLocale(next);
      setLocaleState(saved.locale);
      return;
    }
    localStorage.setItem(STORAGE_KEY, next);
    setLocaleState(next);
  }, []);

  const value = useMemo<I18nValue>(() => {
    const messages = MESSAGES[locale] as Record<string, unknown>;
    return {
      locale,
      setLocale,
      t: (key: string) => lookup(messages, key) ?? lookup(MESSAGES["zh-CN"] as Record<string, unknown>, key) ?? key,
    };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}

/** 基础组件使用：无 Provider 时回退到当前语言词条，避免独立渲染崩溃。 */
export function useOptionalI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (value) return value;
  return {
    locale: activeLocale,
    setLocale: async () => {},
    t: (key: string) =>
      lookup(MESSAGES[activeLocale] as Record<string, unknown>, key) ??
      lookup(MESSAGES["zh-CN"] as Record<string, unknown>, key) ??
      key,
  };
}

export type { Messages };
