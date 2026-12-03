import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { isTauri } from "@/services/ipc";

export function WindowControls() {
  const { t } = useI18n();
  const windows = isTauri() && navigator.userAgent.includes("Windows");
  const [maximized, setMaximized] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!windows) return;
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const update = async () => {
      const value = await appWindow.isMaximized();
      if (!disposed) setMaximized(value);
    };
    void appWindow.onResized(() => { void update().catch(() => {}); }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => {});
    void update().catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [windows]);

  if (!windows) return null;
  const run = async (action: "minimize" | "toggleMaximize" | "close") => {
    try {
      setFailed(false);
      const appWindow = getCurrentWindow();
      // close() must dispatch the native close event so the draft guard still runs.
      await appWindow[action]();
    } catch {
      setFailed(true);
    }
  };
  const maximizeLabel = t(maximized ? "chrome.restoreWindow" : "chrome.maximizeWindow");

  return (
    <div className="mjb-window-controls">
      {failed && <span role="alert" className="mjb-window-error">{t("chrome.windowActionFailed")}</span>}
      <button type="button" title={t("chrome.minimizeWindow")} aria-label={t("chrome.minimizeWindow")}
        onClick={() => void run("minimize")}>
        <Minus size={14} />
      </button>
      <button type="button" title={maximizeLabel} aria-label={maximizeLabel}
        onClick={() => void run("toggleMaximize")}>
        {maximized ? <Copy size={12} /> : <Square size={12} />}
      </button>
      <button type="button" data-window-close title={t("chrome.closeWindow")} aria-label={t("chrome.closeWindow")}
        onClick={() => void run("close")}>
        <X size={15} />
      </button>
    </div>
  );
}
