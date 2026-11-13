"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { FeedbackWidget } from "@/components/feedback/feedback-widget";
import { ModelConnections } from "@/components/settings/model-connections";
import { useTheme } from "@/components/theme-provider";
import { MODES, type Mode } from "@/components/theme-state";
import { Link, useRouter } from "@/i18n/navigation";
import styles from "./settings.module.css";

function subscribeToHashChange(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export default function SettingsPage() {
  const t = useTranslations("settings");
  const tTheme = useTranslations("theme");
  const { mode, setMode } = useTheme();
  const router = useRouter();
  const storageAnchor = useSyncExternalStore<boolean | null>(subscribeToHashChange, () => window.location.hash === "#storage", () => null);

  useEffect(() => {
    // 旧链接 /settings#storage 只用于升级兼容，资料库已独立到 /library。
    if (storageAnchor) router.replace("/library");
  }, [router, storageAnchor]);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className={`workspace-page ${styles.settings}`}>
        <WorkspaceHeading title={t("title")} description={t("description")} />

        <div>
            <section aria-labelledby="general-settings" className="workspace-section">
              <h2 id="general-settings" className="workspace-section-title">{t("general")}</h2>
              <div className="divide-y divide-border">
                <div className="flex items-center justify-between gap-3 py-3">
                  <span className="text-sm">{t("language")}</span>
                  <LanguageSwitcher />
                </div>
                <div className="flex items-center justify-between gap-3 py-3">
                  <label htmlFor="appearance" className="text-sm">{tTheme("label")}</label>
                  <select
                    id="appearance"
                    value={mode}
                    onChange={(event) => setMode(event.target.value as Mode)}
                    className="min-h-9 rounded-md border border-input bg-card px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {MODES.map((option) => <option key={option} value={option}>{tTheme(option)}</option>)}
                  </select>
                </div>
                <div className="py-3"><FeedbackWidget /></div>
              </div>
            </section>

            <section aria-labelledby="model-settings" className="workspace-section">
              <h2 id="model-settings" className="workspace-section-title">{t("modelConnections")}</h2>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">{t("modelConnectionsHint")}</p>
              {storageAnchor === false && <div className="mt-4"><ModelConnections /></div>}
            </section>

            <section aria-labelledby="privacy-settings" className="workspace-section">
              <h2 id="privacy-settings" className="workspace-section-title">{t("privacy")}</h2>
              <div className="mt-2 space-y-2 text-sm leading-6 text-muted-foreground">
                <p>{t("privacyBoundary")}</p>
                <p>{t("privacyNoAutoFallback")}</p>
                <div className="flex flex-wrap gap-4 pt-1 text-xs">
                  <Link className="text-primary hover:underline" href="/privacy">{t("privacyPolicy")}</Link>
                  <Link className="text-primary hover:underline" href="/terms">{t("termsOfService")}</Link>
                  <Link className="text-primary hover:underline" href="/about">{t("aboutMjb")}</Link>
                </div>
              </div>
            </section>
          </div>
      </main>
    </div>
  );
}
