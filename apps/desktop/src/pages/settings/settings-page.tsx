import { useCallback, useMemo, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/ui/page-header";
import { SettingsSection } from "@/components/ui/settings-section";
import { SettingsRow } from "@/components/ui/settings-row";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { MetadataList } from "@/components/ui/metadata-list";
import { Button } from "@/components/ui/button";
import { useI18n, type Locale } from "@/i18n";
import { useTheme, type Accent, type ThemeMode } from "@/theme/theme-context";
import { businessIpc, ipc, isTauri } from "@/services/ipc";
import { buildDiagnosticsText } from "@/lib/diagnostics";
import { CoachPanel } from "@/coach/coach-panel";
import { ModelSettings } from "@/pages/settings/model-settings";
import { FeedbackSection } from "@/pages/settings/feedback-section";
import type { WorkspaceController } from "@/app/workspace-controller";

type Group = "appearance" | "model" | "library" | "privacy" | "about";

function useSaveGroup() {
  const [status, setStatus] = useState<InlineStatusKind>("idle");
  const [touched, setTouched] = useState(false);
  const run = useCallback(async (action: () => Promise<void>) => {
    setTouched(true);
    setStatus("saving");
    try {
      await action();
      setStatus("saved");
    } catch {
      setStatus("failed");
    }
  }, []);
  return { status, touched, run };
}

/**
 * 设置页：外观、模型连接占位、本地资料库只读摘要、隐私、关于、高级诊断。
 * 完整的资料库管理在 `/library`，本页不提供迁移/备份/恢复/清理操作（OAP-04）。
 */
export function SettingsPage() {
  const { t, locale, setLocale } = useI18n();
  const { mode, accent, setMode, setAccent } = useTheme();
  const controller = useOutletContext<WorkspaceController | null>();
  const appearance = useSaveGroup();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<InlineStatusKind>("idle");

  const health = useQuery({ queryKey: ["health"], queryFn: () => ipc.health(), enabled: isTauri() });
  const info = useQuery({ queryKey: ["app-info"], queryFn: () => ipc.appInfo(), enabled: isTauri() });
  const library = useQuery({
    queryKey: ["library-status"],
    queryFn: () => businessIpc.library.status(),
    enabled: isTauri(),
    retry: false,
  });

  const groups: { group: Group; status: InlineStatusKind; touched: boolean }[] = [
    { group: "appearance", status: appearance.status, touched: appearance.touched },
  ];

  const pageStatus = useMemo<InlineStatusKind | null>(() => {
    if (groups.some((entry) => entry.status === "failed")) return "failed";
    if (groups.some((entry) => entry.status === "saving")) return "saving";
    if (groups.some((entry) => entry.status === "saved")) return "saved";
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appearance.status]);

  const pageStatusLabel =
    pageStatus === "failed"
      ? t("settings.pageFailed")
      : pageStatus === "saving"
        ? t("settings.pageSaving")
        : pageStatus === "saved"
          ? t("settings.pageSaved")
          : undefined;

  const copyDiagnostics = useCallback(async () => {
    setCopyStatus("saving");
    try {
      const text = buildDiagnosticsText({
        appVersion: info.data?.version ?? "unknown",
        contractVersion: info.data?.contractVersion ?? "unknown",
        platform: info.data?.platform ?? "unknown",
        arch: info.data?.arch ?? "unknown",
        healthStatus: health.data?.status ?? "unknown",
        checkedAt: health.data?.checkedAt ?? "unknown",
      });
      await navigator.clipboard.writeText(text);
      setCopyStatus("saved");
    } catch {
      setCopyStatus("failed");
    }
  }, [health.data, info.data]);

  return (
    <div className="mjb-page mjb-settings-page">
      <PageHeader
        title={t("pages.settings.title")}
        description={t("pages.settings.description")}
        actions={pageStatus ? <InlineStatus status={pageStatus} message={pageStatusLabel} /> : undefined}
      />

      <SettingsSection
        title={t("settings.appearance")}
        description={t("settings.appearanceDescription")}
        status={appearance.touched ? appearance.status : undefined}
        statusMessage={appearance.status === "failed" ? t("settings.saveFailed") : undefined}
      >
        <SettingsRow label={t("settings.accent")} htmlFor="settings-accent">
          <SegmentedControl
            label={t("settings.accent")}
            value={accent}
            options={[
              { value: "ink" as Accent, label: t("settings.accentInk") },
              { value: "moss" as Accent, label: t("settings.accentMoss") },
              { value: "stone" as Accent, label: t("settings.accentStone") },
              { value: "amber" as Accent, label: t("settings.accentAmber") },
            ]}
            disabled={appearance.status === "saving"}
            onChange={(value) => void appearance.run(() => setAccent(value))}
          />
        </SettingsRow>
        <SettingsRow label={t("settings.theme")} htmlFor="settings-theme">
          <SegmentedControl
            label={t("settings.theme")}
            value={mode}
            options={[
              { value: "system" as ThemeMode, label: t("settings.themeSystem") },
              { value: "light" as ThemeMode, label: t("settings.themeLight") },
              { value: "dark" as ThemeMode, label: t("settings.themeDark") },
            ]}
            disabled={appearance.status === "saving"}
            onChange={(next) => void appearance.run(() => setMode(next))}
          />
        </SettingsRow>
        <SettingsRow label={t("settings.language")} htmlFor="settings-language">
          <SegmentedControl
            label={t("settings.language")}
            value={locale}
            options={[
              { value: "zh-CN" as Locale, label: t("settings.languageZh") },
              { value: "en" as Locale, label: t("settings.languageEn") },
            ]}
            disabled={appearance.status === "saving"}
            onChange={(next) => void appearance.run(() => setLocale(next))}
          />
        </SettingsRow>
        <SettingsRow label={t("settings.sidebar")} description={t("settings.sidebarDescription")}>
          <SegmentedControl
            label={t("settings.sidebar")}
            value={controller?.collapsed ? "collapsed" : "expanded"}
            options={[
              { value: "expanded", label: t("settings.sidebarExpanded") },
              { value: "collapsed", label: t("settings.sidebarCollapsed") },
            ]}
            disabled={!controller || appearance.status === "saving"}
            onChange={(next) => {
              if (!controller) return;
              void appearance.run(async () => {
                const ok = await controller.setSidebarCollapsed(next === "collapsed");
                if (!ok) throw new Error("layout");
              });
            }}
          />
        </SettingsRow>
      </SettingsSection>

      {isTauri() && <SettingsSection id="coach" title={t("desktop.coachMemory")}>
        <CoachPanel/>
      </SettingsSection>}

      <SettingsSection id="models" title={t("business.settingsAiTitle")} description={t("business.settingsAiDescription")}>
        <ModelSettings />
      </SettingsSection>

      <SettingsSection title={t("settings.library")} description={t("settings.libraryDescription")}>
        <MetadataList
          items={[
            {
              label: t("settings.libraryLocation"),
              value: library.data?.libraryDirectory ?? t("settings.libraryNotConfigured"),
              mono: true,
            },
            {
              label: t("settings.libraryName"),
              value: library.data?.libraryName ?? t("settings.notAvailable"),
            },
            {
              label: t("settings.libraryStatus"),
              value: library.data?.libraryId
                ? t("settings.libraryReady")
                : t("settings.libraryStatusPending"),
            },
            {
              label: t("settings.librarySchema"),
              value: library.data ? String(library.data.schemaVersion) : t("settings.notAvailable"),
            },
          ]}
        />
        <p className="mjb-object-status">
          <Link to="/library" className="mjb-ui-button" data-variant="secondary">
            {t("settings.openLibrary")}
          </Link>
        </p>
      </SettingsSection>

      <SettingsSection title={t("settings.privacy")} description={t("settings.privacyDescription")}>
        <MetadataList
          items={[
            { label: t("settings.privacy"), value: t("settings.privacyLocalOnly") },
            { label: t("settings.modelConnection"), value: t("settings.privacyNoCloud") },
          ]}
        />
      </SettingsSection>

      <SettingsSection title={t("settings.feedback")} description={t("settings.feedbackLocalOnly")}>
        <FeedbackSection />
      </SettingsSection>

      <SettingsSection title={t("settings.about")}>
        <MetadataList
          items={[
            { label: t("settings.appVersion"), value: info.data?.version ?? t("settings.notAvailable"), mono: true },
            {
              label: t("settings.contractVersion"),
              value: info.data?.contractVersion ?? t("settings.notAvailable"),
              mono: true,
            },
          ]}
        />
      </SettingsSection>

      <SettingsSection title={t("settings.advanced")} description={t("settings.advancedDescription")}>
        <Button
          variant="ghost"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          {advancedOpen ? t("settings.advancedHide") : t("settings.advancedToggle")}
        </Button>
        {advancedOpen && (
          <div className="mjb-object-status">
            <MetadataList
              items={[
                { label: t("settings.appVersion"), value: info.data?.version ?? t("settings.notAvailable"), mono: true },
                {
                  label: t("settings.contractVersion"),
                  value: info.data?.contractVersion ?? t("settings.notAvailable"),
                  mono: true,
                },
                {
                  label: t("settings.dataDir"),
                  value: (
                    <>
                      <span className="mjb-mono">{health.data?.dataDir ?? t("settings.notAvailable")}</span>
                      <span className="mjb-ui-field-hint"> {t("settings.dataDirNote")}</span>
                    </>
                  ),
                },
                { label: t("settings.healthStatus"), value: health.data?.status ?? t("settings.notAvailable") },
                { label: t("settings.checkedAt"), value: health.data?.checkedAt ?? t("settings.notAvailable"), mono: true },
              ]}
            />
            <p className="mjb-object-status">
              <Button variant="secondary" loading={copyStatus === "saving"} onClick={() => void copyDiagnostics()}>
                {t("settings.advancedCopy")}
              </Button>{" "}
              {copyStatus === "saved" && (
                <InlineStatus status="saved" message={t("settings.advancedCopied")} />
              )}
              {copyStatus === "failed" && (
                <InlineStatus status="failed" message={t("settings.advancedCopyFailed")} />
              )}
            </p>
          </div>
        )}
      </SettingsSection>
    </div>
  );
}
