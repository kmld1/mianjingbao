"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { PanelLeft, BookOpenText } from "lucide-react";
import { usePathname } from "@/i18n/navigation";
import { getDesktopBridge } from "@/lib/desktop-bridge";

const subscribe = () => () => {};

export function DesktopTitlebar() {
  const t = useTranslations();
  const pathname = usePathname();
  const desktop = useSyncExternalStore(subscribe, () => Boolean(getDesktopBridge()), () => false);
  const [collapsed, setCollapsed] = useState(false);
  const sections = [
    { paths: ["/analysis", "/resume", "/jd"], label: t("header.rolePreparation") },
    { paths: ["/mock-interview", "/interview-review"], label: t("mockInterview.title") },
    { paths: ["/training-center"], label: t("header.trainingCenter") },
    { paths: ["/growth", "/profile"], label: t("header.growth") },
    { paths: ["/history"], label: t("header.history") },
    { paths: ["/library"], label: t("header.localLibrary") },
    { paths: ["/settings"], label: t("header.settings") },
  ];
  const current = sections.find(({ paths }) => paths.some((path) => pathname === path || pathname.startsWith(`${path}/`)))?.label ?? t("header.workbench");

  useEffect(() => {
    if (!desktop) return;
    document.documentElement.dataset.desktop = "true";
    document.documentElement.toggleAttribute("data-sidebar-collapsed", collapsed);
  }, [desktop, collapsed]);

  if (!desktop) return null;
  return (
    <div className="desktop-titlebar">
      <div className="desktop-titlebar-sidebar">
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={t("header.toggleSidebar")}
          aria-controls="workspace-destinations"
          aria-expanded={!collapsed}
          className="desktop-titlebar-button"
        >
          <PanelLeft size={16} aria-hidden="true" />
        </button>
        <span className="desktop-titlebar-name">{t("app.title")}</span>
      </div>
      <div className="desktop-titlebar-content">
        <BookOpenText size={14} aria-hidden="true" />
        <span>{current}</span>
      </div>
    </div>
  );
}
