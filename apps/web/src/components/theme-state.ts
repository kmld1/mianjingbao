export const MODES = ["system", "light", "dark"] as const;
export type Mode = (typeof MODES)[number];

export const MODE_KEY = "mianjingbao_mode";
export const SYSTEM_THEME_QUERY = "(prefers-color-scheme: dark)";
const modeCookie = new RegExp(`(?:^|;\\s*)${MODE_KEY}=(${MODES.join("|")})(?:;|$)`);

// Runs before the first paint. Cookies retain preferences across desktop port changes.
export const THEME_BOOTSTRAP = `(() => {
  let mode;
  try { mode = document.cookie.match(${modeCookie})?.[1]; } catch {}
  if (!mode) { try { mode = localStorage.getItem(${JSON.stringify(MODE_KEY)}); } catch {} }
  const dark = mode === "dark" || (mode !== "light" && matchMedia(${JSON.stringify(SYSTEM_THEME_QUERY)}).matches);
  document.documentElement.classList.toggle("dark", dark);
})();`;

export function readMode(): Mode {
  if (typeof window === "undefined") return "system";
  try {
    const stored = document.cookie.match(modeCookie)?.[1];
    if (stored === "system" || stored === "dark" || stored === "light") return stored;
  } catch {}
  try {
    const stored = localStorage.getItem(MODE_KEY);
    if (stored === "system" || stored === "dark" || stored === "light") return stored;
  } catch {}
  return "system";
}
