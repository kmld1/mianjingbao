"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { BookOpenText, ClipboardList, Clock3, Dumbbell, FolderOpen, LayoutGrid, Menu, Mic, Settings, TrendingUp, X } from "lucide-react";
import { Link, usePathname } from "@/i18n/navigation";

export function Header() {
  const t = useTranslations();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuToggle = useRef<HTMLButtonElement>(null);

  const destinations = [
    { href: "/dashboard", label: t("header.workbench"), icon: LayoutGrid, routes: ["/", "/dashboard"] },
    { href: "/analysis", label: t("header.rolePreparation"), icon: ClipboardList, routes: ["/analysis", "/resume", "/jd"] },
    { href: "/mock-interview", label: t("mockInterview.title"), icon: Mic, routes: ["/mock-interview", "/interview-review"] },
    { href: "/training-center", label: t("header.trainingCenter"), icon: Dumbbell, routes: ["/training-center"] },
    { href: "/growth", label: t("header.growth"), icon: TrendingUp, routes: ["/growth", "/profile"] },
    { href: "/history", label: t("header.history"), icon: Clock3, routes: ["/history"] },
  ];

  return (
    <header className="workspace-navigation" data-open={open} onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        menuToggle.current?.focus();
      }
    }}>
      <div className="workspace-brandbar">
        <Link className="workspace-brand" href="/dashboard" prefetch={false} onClick={() => setOpen(false)}>
          <span className="workspace-mark"><BookOpenText size={17} aria-hidden="true" /></span>
          <span>{t("app.title")}</span>
        </Link>
        <button
          type="button"
          ref={menuToggle}
          className="workspace-menu-toggle"
          aria-label={t("header.navigation")}
          aria-expanded={open}
          aria-controls="workspace-destinations"
          onClick={() => setOpen(!open)}
        >
          {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>
      </div>

      <nav id="workspace-destinations" className="workspace-destinations" aria-label={t("header.navigation")}>
        <div className="workspace-links">
          {destinations.map(({ href, icon: Icon, label, routes }) => {
            const active = routes.some((route) => pathname === route || (route !== "/" && pathname.startsWith(`${route}/`)));
            return (
              <Link key={href} className="workspace-link" href={href} title={label} prefetch={false} aria-current={active ? "page" : undefined} onClick={() => setOpen(false)}>
                <Icon size={17} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            );
          })}
        </div>
        <div className="workspace-links workspace-utilities">
          <Link
            className="workspace-link"
            href="/library"
            title={t("header.localLibrary")}
            prefetch={false}
            aria-current={pathname === "/library" ? "page" : undefined}
            onClick={() => setOpen(false)}
          >
            <FolderOpen size={17} aria-hidden="true" />
            <span>{t("header.localLibrary")}</span>
          </Link>
          <Link
            className="workspace-link"
            href="/settings"
            title={t("header.settings")}
            prefetch={false}
            aria-current={pathname === "/settings" ? "page" : undefined}
            onClick={() => setOpen(false)}
          >
            <Settings size={17} aria-hidden="true" />
            <span>{t("header.settings")}</span>
          </Link>
        </div>
      </nav>
    </header>
  );
}
