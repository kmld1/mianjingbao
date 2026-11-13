"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { MODE_KEY, SYSTEM_THEME_QUERY, readMode, type Mode } from "./theme-state";
import { getDesktopBridge } from "@/lib/desktop-bridge";

const ThemeContext = createContext<{ mode: Mode; setMode: (mode: Mode) => void }>({
  mode: "system",
  setMode: () => {},
});

function subscribeToStoredMode(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState<Mode | null>(null);
  const storedMode = useSyncExternalStore(subscribeToStoredMode, readMode, () => "system" as Mode);
  const mode = preference ?? storedMode;

  useEffect(() => {
    const media = window.matchMedia(SYSTEM_THEME_QUERY);
    const selected = preference ?? readMode();
    void getDesktopBridge()?.setTheme(selected).catch(() => {});
    const apply = () => {
      document.documentElement.classList.toggle("dark", selected === "dark" || (selected === "system" && media.matches));
    };
    apply();
    if (selected !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [mode, preference]);

  function setMode(nextMode: Mode) {
    try { document.cookie = `${MODE_KEY}=${nextMode};Path=/;Max-Age=31536000;SameSite=Lax`; } catch {}
    try { localStorage.setItem(MODE_KEY, nextMode); } catch {}
    setPreference(nextMode);
  }

  return <ThemeContext.Provider value={{ mode, setMode }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
