import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { List } from "@/components/ui/list";
import { localizedError, useI18n } from "@/i18n";
import {
  businessIpc,
  isTauri,
  type BackupPreview,
  type BackupSummary,
  type ImportOutcome,
  type LibraryListView,
  type LibraryStatus,
  type RestoreOutcome,
  type SwitchLibraryResult,
} from "@/services/ipc";

export function LibraryPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<LibraryStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sourcePath, setSourcePath] = useState("");
  const [reportsDir, setReportsDir] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [importing, setImporting] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [importProgress, setImportProgress] = useState<{ percent: number; stage: string } | null>(null);
  const [backupPath, setBackupPath] = useState("");
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupResult, setBackupResult] = useState<BackupSummary | null>(null);
  const [restorePath, setRestorePath] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [allowReplace, setAllowReplace] = useState(false);
  const [restoreCredentials, setRestoreCredentials] = useState(false);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreOutcome | null>(null);
  const [libraryView, setLibraryView] = useState<LibraryListView | null>(null);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [libraryName, setLibraryName] = useState("");
  const [libraryPath, setLibraryPath] = useState("");
  const [librarySwitch, setLibrarySwitch] = useState(true);
  const [switchResult, setSwitchResult] = useState<SwitchLibraryResult | null>(null);
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setLibraryView(await businessIpc.library.list());
    } catch (caught) {
      setLibraryNotice(localizedError(caught, t("business.loadFailed")));
    }
    try {
      setStatus(await businessIpc.library.status());
      setError(null);
    } catch (caught) {
      setStatus(null);
      setError(localizedError(caught, t("business.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const runImport = async () => {
    if (!confirm) return;
    setImporting(true);
    setError(null);
    setOutcome(null);
    setImportProgress({ percent: 1, stage: "prepare" });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<{ percent: number; stage: string }>(
        "library-import-progress",
        (event) => setImportProgress(event.payload),
      );
    } catch {
      unlisten = null;
    }
    try {
      const result = await businessIpc.library.importLegacy(sourcePath, reportsDir, true);
      setOutcome(result);
      setImportProgress({ percent: 100, stage: "done" });
      await load();
    } catch (caught) {
      setError(localizedError(caught, t("business.saveFailed")));
    } finally {
      unlisten?.();
      setImporting(false);
    }
  };

  const createBackup = async () => {
    setBackupBusy(true);
    setError(null);
    setBackupResult(null);
    try {
      const result = await businessIpc.library.createBackup({
        destPath: backupPath,
        includeCredentials,
        passphrase: includeCredentials ? backupPassphrase : undefined,
      });
      setBackupResult(result);
    } catch (caught) {
      setError(localizedError(caught, t("business.saveFailed")));
    } finally {
      setBackupBusy(false);
    }
  };

  const loadPreview = async () => {
    setPreviewBusy(true);
    setError(null);
    setPreview(null);
    setRestoreResult(null);
    try {
      setPreview(await businessIpc.library.previewBackup(restorePath));
    } catch (caught) {
      setError(localizedError(caught, t("business.backupInvalid")));
    } finally {
      setPreviewBusy(false);
    }
  };

  const restoreBackup = async () => {
    setRestoreBusy(true);
    setError(null);
    setRestoreResult(null);
    try {
      const result = await businessIpc.library.restoreBackup({
        backupPath: restorePath,
        allowReplace,
        passphrase: restoreCredentials ? restorePassphrase : undefined,
        restoreCredentials,
      });
      setRestoreResult(result);
      await load();
      if (result.workspaceRestoreError) {
        setError(t("business.restoreWorkspaceFailed"));
      }
    } catch (caught) {
      setError(localizedError(caught, t("business.restoreFailed")));
    } finally {
      setRestoreBusy(false);
    }
  };

  const runLibraryMutation = async (mode: "create" | "register") => {
    setLibraryBusy(true);
    setLibraryNotice(null);
    setSwitchResult(null);
    try {
      const input = {
        name: libraryName,
        path: libraryPath,
        switchTo: librarySwitch,
      };
      const result =
        mode === "create"
          ? await businessIpc.library.create(input)
          : await businessIpc.library.register(input);
      setLibraryNotice(
        result.warnings.length > 0
          ? result.warnings.join(" ")
          : mode === "create"
            ? t("business.libraryCreated")
            : t("business.libraryRegistered"),
      );
      if (result.switchResult) setSwitchResult(result.switchResult);
      await load();
    } catch (caught) {
      setLibraryNotice(localizedError(caught, t("business.saveFailed")));
    } finally {
      setLibraryBusy(false);
    }
  };

  const switchLibrary = async (id: string) => {
    setLibraryBusy(true);
    setLibraryNotice(null);
    setSwitchResult(null);
    setError(null);
    try {
      const result = await businessIpc.library.switchTo(id);
      setSwitchResult(result);
      await load();
    } catch (caught) {
      setError(localizedError(caught, t("business.librarySwitchFailed")));
    } finally {
      setLibraryBusy(false);
    }
  };

  return (
    <div className="mjb-page">
      <PageHeader title={t("library.title")} description={t("library.description")} />

      {!isTauri() ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : loading ? (
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : (
        <>
          <section className="mjb-section" aria-labelledby="library-list">
            <h2 id="library-list" className="mjb-section-title">{t("business.libraryList")}</h2>
            <p className="mjb-note">{t("business.libraryListDescription")}</p>
            {libraryView?.registryError && (
              <p className="mjb-note" data-tone="warning" role="alert">
                {t("business.libraryRegistryReadOnly")} · {libraryView.registryError}
              </p>
            )}
            {libraryNotice && <p className="mjb-note" role="status">{libraryNotice}</p>}
            {switchResult && (
              <div aria-live="polite">
                <p className="mjb-note" role="status">
                  {t("business.librarySwitched")} · {switchResult.name}
                </p>
                <MetadataList
                  items={[
                    { label: "libraryId", value: switchResult.libraryId, mono: true },
                    { label: "directory", value: switchResult.path, mono: true },
                    {
                      label: t("business.librarySession"),
                      value: switchResult.sessionRestored
                        ? t("common.yes")
                        : t("common.no"),
                    },
                  ]}
                />
                {!switchResult.registrySaved && (
                  <p className="mjb-note" data-tone="warning" role="alert">
                    {t("business.libraryRegistryUnsaved")}
                  </p>
                )}
                <div className="mjb-business-toolbar">
                  <Button variant="secondary" onClick={() => window.location.reload()}>
                    {t("business.reloadWorkspace")}
                  </Button>
                </div>
              </div>
            )}
            {libraryView && libraryView.libraries.length > 0 ? (
              <List
                label={t("business.libraryList")}
                items={libraryView.libraries.map((library) => ({
                  id: library.id,
                  content: (
                    <div className="mjb-business-row">
                      <div className="mjb-business-main">
                        <strong>{library.name}</strong>
                        {library.active && (
                          <span className="mjb-business-muted"> · {t("business.libraryActive")}</span>
                        )}
                        {!library.available && (
                          <span className="mjb-business-muted"> · {t("business.libraryUnavailable")}</span>
                        )}
                        <p className="mjb-business-muted">{library.path}</p>
                      </div>
                      <div className="mjb-business-actions">
                        <Button
                          size="sm"
                          disabled={library.active || !library.available || libraryBusy}
                          onClick={() => void switchLibrary(library.id)}
                        >
                          {library.active
                            ? t("business.libraryActive")
                            : t("business.librarySwitch")}
                        </Button>
                      </div>
                    </div>
                  ),
                }))}
              />
            ) : (
              <p className="mjb-business-muted">{t("business.libraryEmpty")}</p>
            )}

            <h3 className="mjb-section-title">{t("business.libraryAdd")}</h3>
            <div className="mjb-business-form">
              <Field label={t("business.libraryName")}>
                <Input value={libraryName} onChange={(event) => setLibraryName(event.target.value)} />
              </Field>
              <Field label={t("business.libraryPath")}>
                <Input value={libraryPath} onChange={(event) => setLibraryPath(event.target.value)} />
              </Field>
              <label>
                <input
                  type="checkbox"
                  checked={librarySwitch}
                  onChange={(event) => setLibrarySwitch(event.target.checked)}
                />{" "}
                {t("business.librarySwitchAfter")}
              </label>
              <div className="mjb-business-toolbar">
                <Button
                  variant="primary"
                  loading={libraryBusy}
                  disabled={!libraryName.trim() || !libraryPath.trim()}
                  onClick={() => void runLibraryMutation("create")}
                >
                  {t("business.libraryCreate")}
                </Button>
                <Button
                  variant="secondary"
                  loading={libraryBusy}
                  disabled={!libraryPath.trim()}
                  onClick={() => void runLibraryMutation("register")}
                >
                  {t("business.libraryRegister")}
                </Button>
              </div>
            </div>
          </section>

          <section className="mjb-section" aria-labelledby="library-status">
            <h2 id="library-status" className="mjb-section-title">{t("business.libraryStatus")}</h2>
            {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
            {status && (
              <>
                <MetadataList
                  items={[
                    { label: "status", value: status.status },
                    { label: "library", value: status.libraryName ?? "" },
                    { label: "libraryId", value: status.libraryId ?? "", mono: true },
                    { label: "directory", value: status.libraryDirectory ?? "", mono: true },
                    { label: "database", value: status.databasePath ?? "", mono: true },
                    { label: "schema", value: String(status.schemaVersion), mono: true },
                    { label: "owner", value: status.ownerId ?? "", mono: true },
                  ]}
                />
                <h3 className="mjb-section-title">{t("business.libraryCounts")}</h3>
                <MetadataList
                  items={[
                    { label: t("business.countResumes"), value: String(status.counts.resumes) },
                    { label: t("business.countJds"), value: String(status.counts.jobDescriptions) },
                    { label: t("business.countAnalyses"), value: String(status.counts.analyses) },
                    { label: t("business.countInterviews"), value: String(status.counts.interviews) },
                    { label: t("business.countTraining"), value: String(status.counts.trainingTasks) },
                    { label: t("business.countReports"), value: String(status.counts.reports) },
                  ]}
                />
                {status.sourceDiverged && (
                  <p className="mjb-note" data-tone="warning" role="alert">{t("business.sourceDiverged")}</p>
                )}
              </>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="library-import">
            <h2 id="library-import" className="mjb-section-title">{t("business.libraryImport")}</h2>
            <p className="mjb-note">{t("business.libraryImportDescription")}</p>
            <div className="mjb-business-form">
              <Field label={t("business.sourcePath")}>
                <Input value={sourcePath} onChange={(event) => setSourcePath(event.target.value)} />
              </Field>
              <Field label={t("business.reportsPath")}>
                <Input value={reportsDir} onChange={(event) => setReportsDir(event.target.value)} />
              </Field>
              <label>
                <input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />{" "}
                {t("business.importConfirm")}
              </label>
              <div className="mjb-business-toolbar">
                <Button
                  variant="primary"
                  loading={importing}
                  disabled={!confirm || !sourcePath.trim() || !reportsDir.trim()}
                  onClick={() => void runImport()}
                >
                  {t("business.import")}
                </Button>
              </div>
            </div>
            {importing && (
              <div aria-live="polite">
                <progress
                  className="mjb-mission-progress"
                  value={importProgress?.percent ?? 1}
                  max={100}
                  aria-label={t("business.import")}
                  aria-valuetext={`${importProgress?.percent ?? 1}%`}
                />
                <p className="mjb-note">
                  {t(`business.importStage_${importProgress?.stage ?? "prepare"}`)}
                </p>
              </div>
            )}
            {outcome && (
              <div aria-live="polite">
                <p className="mjb-note" role="status">{t("business.importDone")} · {outcome.elapsedMs} ms</p>
                <MetadataList
                  items={[
                    { label: "source", value: outcome.sourcePath, mono: true },
                    { label: "sha256", value: outcome.sourceSha256, mono: true },
                    { label: "target", value: outcome.targetPath, mono: true },
                    { label: "integrity", value: outcome.integrityCheck },
                    { label: "reports", value: String(outcome.reportFiles) },
                  ]}
                />
              </div>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="library-backup">
            <h2 id="library-backup" className="mjb-section-title">{t("business.backupTitle")}</h2>
            <p className="mjb-note">{t("business.backupDescription")}</p>
            <div className="mjb-business-form">
              <Field label={t("business.backupPath")}>
                <Input value={backupPath} onChange={(event) => setBackupPath(event.target.value)} />
              </Field>
              <label>
                <input
                  type="checkbox"
                  checked={includeCredentials}
                  onChange={(event) => setIncludeCredentials(event.target.checked)}
                />{" "}
                {t("business.backupIncludeCredentials")}
              </label>
              {includeCredentials && (
                <>
                  <p className="mjb-note" data-tone="warning">{t("business.backupCredentialWarning")}</p>
                  <Field label={t("business.backupPassphrase")}>
                    <Input
                      type="password"
                      value={backupPassphrase}
                      onChange={(event) => setBackupPassphrase(event.target.value)}
                    />
                  </Field>
                </>
              )}
              <div className="mjb-business-toolbar">
                <Button
                  variant="primary"
                  loading={backupBusy}
                  disabled={!backupPath.trim() || (includeCredentials && backupPassphrase.length < 8)}
                  onClick={() => void createBackup()}
                >
                  {t("business.backupCreate")}
                </Button>
              </div>
            </div>
            {backupResult && (
              <div aria-live="polite">
                <p className="mjb-note" role="status">{t("business.backupDone")}</p>
                <MetadataList
                  items={[
                    { label: "file", value: backupResult.path, mono: true },
                    { label: "sha256", value: backupResult.sha256, mono: true },
                    { label: "bytes", value: String(backupResult.bytes) },
                    { label: "schema", value: String(backupResult.schemaVersion) },
                    { label: "reports", value: String(backupResult.reportCount) },
                    {
                      label: t("business.backupIncludeCredentials"),
                      value: backupResult.credentialsIncluded ? t("common.yes") : t("common.no"),
                    },
                  ]}
                />
              </div>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="library-restore">
            <h2 id="library-restore" className="mjb-section-title">{t("business.restoreTitle")}</h2>
            <p className="mjb-note" data-tone="warning">{t("business.restoreDescription")}</p>
            <div className="mjb-business-form">
              <Field label={t("business.restorePath")}>
                <Input value={restorePath} onChange={(event) => setRestorePath(event.target.value)} />
              </Field>
              <div className="mjb-business-toolbar">
                <Button
                  variant="secondary"
                  loading={previewBusy}
                  disabled={!restorePath.trim()}
                  onClick={() => void loadPreview()}
                >
                  {t("business.restorePreview")}
                </Button>
              </div>
              {preview && (
                <MetadataList
                  items={[
                    { label: "schema", value: String(preview.schemaVersion) },
                    { label: "createdAt", value: preview.createdAt },
                    { label: "reports", value: String(preview.reportCount) },
                    { label: "resumes", value: String(preview.counts.resumes) },
                    { label: "analyses", value: String(preview.counts.analyses) },
                    {
                      label: t("business.backupIncludeCredentials"),
                      value: preview.credentialsIncluded ? t("common.yes") : t("common.no"),
                    },
                  ]}
                />
              )}
              <label>
                <input
                  type="checkbox"
                  checked={allowReplace}
                  onChange={(event) => setAllowReplace(event.target.checked)}
                />{" "}
                {t("business.restoreReplace")}
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={restoreCredentials}
                  onChange={(event) => setRestoreCredentials(event.target.checked)}
                />{" "}
                {t("business.restoreCredentials")}
              </label>
              {restoreCredentials && (
                <Field label={t("business.backupPassphrase")}>
                  <Input
                    type="password"
                    value={restorePassphrase}
                    onChange={(event) => setRestorePassphrase(event.target.value)}
                  />
                </Field>
              )}
              <div className="mjb-business-toolbar">
                <Button
                  variant="danger"
                  loading={restoreBusy}
                  disabled={!preview || !allowReplace}
                  onClick={() => void restoreBackup()}
                >
                  {t("business.restoreAction")}
                </Button>
              </div>
            </div>
            {restoreResult && (
              <div aria-live="polite">
                <p className="mjb-note" role="status">{t("business.restoreDone")}</p>
                <MetadataList
                  items={[
                    { label: "target", value: restoreResult.targetDir, mono: true },
                    { label: "database", value: restoreResult.databaseFile, mono: true },
                    { label: "reports", value: String(restoreResult.reportCount) },
                    { label: "resumes", value: String(restoreResult.counts.resumes) },
                    {
                      label: t("business.restoreCredentials"),
                      value: restoreResult.credentialsRestored ? t("common.yes") : t("common.no"),
                    },
                    {
                      label: t("business.restoreWorkspace"),
                      value: restoreResult.workspaceRestored ? t("common.yes") : t("common.no"),
                    },
                    {
                      label: t("business.restorePreDir"),
                      value: restoreResult.preRestoreDir ?? t("business.restoreNoPreDir"),
                      mono: true,
                    },
                  ]}
                />
                {restoreResult.switchedCurrentLibrary && (
                  <p className="mjb-note">{t("business.restoreReload")}</p>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}