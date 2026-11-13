"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Archive, Download, FolderOpen, Loader2, RefreshCcw, Upload } from "lucide-react";
import { toast } from "sonner";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { Button } from "@/components/ui/button";
import { getDesktopBridge, type DesktopDataInfo, type DesktopFileToken, type DesktopInspectResult } from "@/lib/desktop-bridge";
import styles from "./library.module.css";

interface SystemInfo {
  appVersion: string;
  database: { migrationsApplied: number; status: string };
}

type DataFileSelection = { action: "import" | "restore"; file: DesktopFileToken; inspected: DesktopInspectResult };
const subscribeToBridge = () => () => {};

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export default function LibraryPage() {
  const t = useTranslations("library");
  const locale = useLocale();
  const [dataInfo, setDataInfo] = useState<DesktopDataInfo | null>(null);
  const [dataInfoFailed, setDataInfoFailed] = useState(false);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [selection, setSelection] = useState<DataFileSelection | null>(null);
  const [importProfileId, setImportProfileId] = useState("");
  const [copySecretKey, setCopySecretKey] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const bridge = useSyncExternalStore(subscribeToBridge, getDesktopBridge, () => null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const selectedToken = selection?.file.token;
  useEffect(() => { if (selectedToken) previewHeading.current?.focus(); }, [selectedToken]);

  const refreshDataInfo = useCallback(async (signal?: AbortSignal) => {
    if (!bridge) return;
    try {
      const info = await bridge.getDataInfo();
      if (signal?.aborted) return;
      setDataInfo(info);
      setDataInfoFailed(false);
    } catch {
      if (!signal?.aborted) setDataInfoFailed(true);
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return refreshDataInfo(controller.signal);
    });
    void (async () => {
      try {
        const res = await fetch("/api/settings/system", { credentials: "include", cache: "no-store", signal: controller.signal });
        const json = await res.json().catch(() => null);
        if (!controller.signal.aborted && json?.success && json?.data) setSystemInfo(json.data as SystemInfo);
      } catch {
        // 运行状态不可用时保留空状态。
      }
    })();
    return () => controller.abort();
  }, [bridge, refreshDataInfo]);

  const handleLibrary = async (action: "move" | "switch" | "open" | "reports") => {
    if (!bridge) return;
    setBusy(action);
    try {
      if (action === "open") await bridge.openDataDirectory();
      else if (action === "reports") await bridge.openReportsDirectory();
      else {
        const result = await (action === "move" ? bridge.chooseDataDirectory() : bridge.switchDataDirectory());
        if (result.status !== "cancelled") toast.success(t("restarting"));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("operationFailed"));
    } finally {
      setBusy(null);
    }
  };

  const handleBackup = async () => {
    if (!bridge) return;
    setBusy("backup");
    try {
      await bridge.backupNow();
      await refreshDataInfo();
      toast.success(t("backupCreated"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("backupFailed"));
    } finally {
      setBusy(null);
    }
  };

  const handleChooseFile = async (action: DataFileSelection["action"]) => {
    if (!bridge) return;
    setBusy(action);
    try {
      const chosen = await bridge.chooseDataFile();
      if (!chosen) return;
      setSelection(null);
      setImportProfileId("");
      setCopySecretKey(false);
      const inspected = await bridge.inspectDataFile(chosen.token);
      setSelection({ action, file: chosen, inspected });
      if (action === "import" && inspected.profiles.length === 1) setImportProfileId(inspected.profiles[0].id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("operationFailed"));
    } finally {
      setBusy(null);
    }
  };

  const handleImport = async () => {
    if (!bridge || selection?.action !== "import" || !importProfileId) return;
    setBusy("import");
    try {
      const result = await bridge.importDataFile({
        token: selection.file.token,
        profileId: importProfileId,
        copySecretKey,
      });
      if (result.status === "needs_profile_selection") {
        const profiles = result.profiles ?? [];
        setSelection({ ...selection, inspected: { ...selection.inspected, profiles } });
        setImportProfileId(profiles.length === 1 ? profiles[0].id : "");
        return;
      }
      if (result.status === "cancelled") return;
      if (result.secretKeyInvalid) {
        toast.warning(t("importSecretInvalid"), { duration: 8000 });
      } else if (!result.secretKeyCopied && selection.inspected.encryptedSecretCount > 0) {
        toast.warning(t("importSecretMissing"), { duration: 8000 });
      }
      toast.success(t("importCompleted"));
      setSelection(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("operationFailed"));
    } finally {
      setBusy(null);
    }
  };

  const handleRestore = async () => {
    if (!bridge || selection?.action !== "restore") return;
    setBusy("restore");
    try {
      const result = await bridge.restoreDataFile({ token: selection.file.token });
      if (result.status === "cancelled") return;
      toast.success(t("restoreCompleted"));
      setSelection(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("operationFailed"));
    } finally {
      setBusy(null);
    }
  };

  const handleArchiveData = async () => {
    if (!bridge) return;
    setBusy("archive");
    try {
      const result = await bridge.clearData({ confirmed: true, locale: locale === "en" ? "en" : "zh-CN" });
      if (result.status === "cancelled") return;
      toast.success(t("archiveCompleted"));
      setConfirmArchive(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("operationFailed"));
    } finally {
      setBusy(null);
    }
  };

  const importInspect = selection?.action === "import" ? selection.inspected : null;
  const restoreInspect = selection?.action === "restore" ? selection.inspected : null;
  const profiles = importInspect?.profiles ?? [];

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className={`workspace-page ${styles.library}`}>
        <WorkspaceHeading title={t("title")} description={t("description")} />

        {!bridge ? (
          <p className="text-sm text-muted-foreground">{t("browserOnly")}</p>
        ) : (
          <div>
            <section aria-labelledby="current-library" className="workspace-section">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="current-library" className="workspace-section-title">{t("currentTitle")}</h2>
                  <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">{t("currentHint")}</p>
                </div>
                {dataInfo && <span className="text-xs text-muted-foreground">
                  {dataInfo.isCustomDataDir ? t("customLocation") : t("defaultLocation")}
                </span>}
              </div>

              <p className="mt-4 break-all font-mono text-xs leading-5">
                {dataInfo?.dataDir ?? (dataInfoFailed ? "—" : t("loadingLibrary"))}
              </p>
              {dataInfoFailed && <div role="status" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {t("loadLibraryFailed")}
                <Button size="sm" variant="outline" onClick={() => void refreshDataInfo()} disabled={busy !== null}>{t("retry")}</Button>
              </div>}

              <dl className="mt-4 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
                <Metadata label={t("databaseSize")} value={dataInfo ? formatBytes(dataInfo.databaseSize) : "—"} mono />
                <Metadata label={t("lastActivation")} value={dataInfo ? dataInfo.lastActivation?.at ? new Date(dataInfo.lastActivation.at).toLocaleString(locale) : t("never") : "—"} />
                <Metadata label={t("version")} value={systemInfo?.appVersion ?? dataInfo?.appVersion ?? "0.1.0"} mono />
                <Metadata label={t("migrations")} value={systemInfo ? String(systemInfo.database.migrationsApplied) : "—"} mono />
                <Metadata label={t("databasePath")} value={dataInfo?.databasePath ?? "—"} mono wide />
              </dl>

              <div className="mt-5 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void handleLibrary("move")} disabled={busy !== null}>
                  {busy === "move" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {t("moveLibrary")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void handleLibrary("switch")} disabled={busy !== null}>
                  {busy === "switch" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {t("switchLibrary")}
                </Button>
                <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => void handleLibrary("open")} disabled={busy !== null}>
                  <FolderOpen className="size-3.5" />{t("openLibrary")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void handleLibrary("reports")} disabled={busy !== null}>
                  {t("openReports")}
                </Button>
              </div>
              <p className="mt-2 max-w-3xl text-xs leading-5 text-muted-foreground">{t("locationHint")}</p>
            </section>

            <section aria-labelledby="backup-library" className="workspace-section">
              <h2 id="backup-library" className="workspace-section-title">{t("backupTitle")}</h2>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">{t("backupHint")}</p>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" className="gap-1" onClick={() => void handleBackup()} disabled={busy !== null}>
                  {busy === "backup" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  {t("backupNow")}
                </Button>
                <Button size="sm" variant="outline" className="gap-1" onClick={() => void handleChooseFile("import")} disabled={busy !== null}>
                  {busy === "import" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  {t("importData")}
                </Button>
                <Button size="sm" variant="outline" className="gap-1" onClick={() => void handleChooseFile("restore")} disabled={busy !== null}>
                  {busy === "restore" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCcw className="h-3.5 w-3.5" />}
                  {t("restoreBackup")}
                </Button>
              </div>

              <div className="mt-3 space-y-1 text-xs leading-5 text-muted-foreground">
                <p>{t("importHint")}</p>
                <p>{t("restoreHint")}</p>
              </div>

              {importInspect && (
                <div className="workspace-note mt-4 space-y-3">
                  <h3 ref={previewHeading} tabIndex={-1} className="text-sm font-medium">{t("importData")}</h3>
                  <p className="break-all font-mono text-xs">{selection?.file.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("inspectSummary", { profiles: importInspect.profiles.length, migrations: importInspect.migrationNames.length, size: formatBytes(importInspect.size) })}
                  </p>
                  {importInspect.encryptedSecretCount > 0 && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      {t("importSecretsCount", { count: importInspect.encryptedSecretCount })}
                    </p>
                  )}
                  {profiles.length === 0 && <p role="status" className="text-xs text-muted-foreground">{t("importNoProfiles")}</p>}
                  {profiles.length > 1 && (
                    <div className="space-y-1">
                      <label htmlFor="import-profile" className="text-xs text-muted-foreground">{t("importProfileTitle")}</label>
                      <select
                        id="import-profile"
                        className="min-h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                        disabled={busy !== null}
                        value={importProfileId}
                        onChange={(event) => setImportProfileId(event.target.value)}
                      >
                        <option value="">—</option>
                        {profiles.map((profile) => (
                          <option key={profile.id} value={profile.id}>{profile.name || profile.id}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input type="checkbox" checked={copySecretKey} disabled={busy !== null} onChange={(event) => setCopySecretKey(event.target.checked)} />
                    {t("copySecretKey")}
                  </label>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => void handleImport()} disabled={busy !== null || !importProfileId}>
                      {busy === "import" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      {t("importData")}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setSelection(null)}>{t("cancel")}</Button>
                  </div>
                </div>
              )}

              {restoreInspect && (
                <div className="workspace-note mt-4 space-y-3">
                  <h3 ref={previewHeading} tabIndex={-1} className="text-sm font-medium">{t("restoreBackup")}</h3>
                  <p className="break-all font-mono text-xs">{selection?.file.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("inspectSummary", { profiles: restoreInspect.profiles.length, migrations: restoreInspect.migrationNames.length, size: formatBytes(restoreInspect.size) })}
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => void handleRestore()} disabled={busy !== null}>
                      {busy === "restore" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      {t("restoreBackup")}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setSelection(null)}>{t("cancel")}</Button>
                  </div>
                </div>
              )}

              {dataInfo && dataInfo.backups.length > 0 && (
                <div className="mt-5 space-y-1.5">
                  <p className="text-sm font-medium">{t("backups")}</p>
                  <ul className="space-y-1 text-xs text-muted-foreground">
                    {dataInfo.backups.slice(0, 8).map((backup) => (
                      <li key={backup.name} className="flex flex-wrap justify-between gap-2 border-b border-border/60 pb-1 last:border-0">
                        <span className="break-all font-mono">{backup.name}</span>
                        <span className="flex-shrink-0">{new Date(backup.createdAt).toLocaleString(locale)} · {formatBytes(backup.size)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <section aria-labelledby="archive-library" className="workspace-section">
              <h2 id="archive-library" className="workspace-section-title">{t("archiveTitle")}</h2>
              <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">{t("archiveHint")}</p>
              {!confirmArchive ? (
                <Button size="sm" variant="outline" className="mt-4 gap-1 text-red-500" onClick={() => setConfirmArchive(true)} disabled={busy !== null}>
                  <Archive className="h-3.5 w-3.5" />{t("archiveData")}
                </Button>
              ) : (
                <div className="workspace-note mt-4 space-y-2" data-tone="danger">
                  <p className="text-sm text-red-500">{t("archiveConfirmHint")}</p>
                  <div className="flex gap-2">
                    <Button size="sm" variant="destructive" onClick={() => void handleArchiveData()} disabled={busy !== null}>
                      {busy === "archive" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      {t("archiveConfirm")}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setConfirmArchive(false)}>{t("cancel")}</Button>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

function Metadata({ label, value, mono, wide }: { label: string; value: string; mono?: boolean; wide?: boolean }) {
  return (
    <div className={`flex flex-wrap justify-between gap-2 border-b border-border/60 py-1.5 ${wide ? "sm:col-span-2" : ""}`}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`break-all text-right ${mono ? "font-mono text-xs" : ""}`}>{value}</dd>
    </div>
  );
}
