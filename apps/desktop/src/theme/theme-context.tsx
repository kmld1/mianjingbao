import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Accent } from "@mianjingbao/contracts";
import { ipc, isTauri } from "@/services/ipc";

export type ThemeMode = "system" | "light" | "dark";
export type { Accent };

const STORAGE_KEY = "mjb.theme";
const ACCENT_KEY = "mjb.accent";

interface ThemeValue {
  mode: ThemeMode;
  accent: Accent;
  resolved: "light" | "dark";
  setMode: (mode: ThemeMode) => Promise<void>;
  setAccent: (accent: Accent) => Promise<void>;
}

const ThemeContext = createContext<ThemeValue | null>(null);

function readInitialMode(): ThemeMode {
  if (isTauri()) return "system";
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Browser preview can run without storage.
  }
  return stored === "light" || stored === "dark" || stored === "system" ? stored : "system";
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readInitialAccent(): Accent {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(ACCENT_KEY);
  } catch {
    // Browser preview can run without storage.
  }
  return stored === "moss" || stored === "stone" || stored === "amber" ? stored : "ink";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readInitialMode);
  const [accent, setAccentState] = useState<Accent>(readInitialAccent);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const resolved: "light" | "dark" = mode === "system" ? (systemDark ? "dark" : "light") : mode;

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
  }, [resolved]);

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
  }, [accent]);

  // 桌面运行时以 Rust 侧持久化值为准。
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    ipc.getTheme()
      .then((pref) => {
        if (!cancelled) setModeState(pref.mode);
      })
      .catch(() => {});
    ipc.getAccent()
      .then((pref) => {
        if (!cancelled) setAccentState(pref.accent);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const setMode = useCallback(async (next: ThemeMode) => {
    if (isTauri()) {
      const saved = await ipc.setTheme(next);
      setModeState(saved.mode);
      return;
    }
    localStorage.setItem(STORAGE_KEY, next);
    setModeState(next);
  }, []);

  const setAccent = useCallback(async (next: Accent) => {
    if (isTauri()) {
      const saved = await ipc.setAccent(next);
      setAccentState(saved.accent);
      return;
    }
    localStorage.setItem(ACCENT_KEY, next);
    setAccentState(next);
  }, []);

  const value = useMemo<ThemeValue>(
    () => ({ mode, accent, resolved, setMode, setAccent }),
    [mode, accent, resolved, setMode, setAccent],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme must be used inside ThemeProvider");
  return value;
}
