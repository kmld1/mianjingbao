import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { List } from "@/components/ui/list";
import { MetadataList } from "@/components/ui/metadata-list";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { localizedError, useI18n } from "@/i18n";
import { memoryLayerLabel, statusLabel } from "@/i18n/labels";
import {
  businessIpc,
  isTauri,
  type AgentRunDetail,
  type AgentRunSummary,
  type AuditEventView,
  type AuditFilter,
  type AuditSummary,
  type EventLogEntry,
  type EventLogExport,
  type EventLogFilter,
} from "@/services/ipc";

type Tab = "runs" | "events" | "log";

/** 审计事件只展示已投影的安全字段；未知字段一律丢弃。 */
const DETAIL_KEYS = new Set([
  "status",
  "from",
  "to",
  "layer",
  "kind",
  "sourceKind",
  "evidenceCount",
  "providerId",
  "model",
  "previousLibraryId",
  "sessionRestored",
  "registrySaved",
  "bytes",
  "reportCount",
  "credentialsIncluded",
  "switched",
  "switchedCurrentLibrary",
  "credentialsRestored",
  "preRestore",
  "reportFiles",
  "integrityCheck",
  "foreignKeyViolations",
]);

function detailText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function detailItems(detail: Record<string, unknown>) {
  return Object.entries(detail)
    .filter(([key, value]) => DETAIL_KEYS.has(key) && detailText(value) !== "")
    .map(([key, value]) => ({ label: key, value: detailText(value) }));
}

export function AuditPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>("runs");
  const [summary, setSummary] = useState<AuditSummary | null>(null);
  const [runs, setRuns] = useState<AgentRunSummary[]>([]);
  const [events, setEvents] = useState<AuditEventView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("all");
  const [runStatus, setRunStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState<AuditFilter>({});
  const [detail, setDetail] = useState<AgentRunDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [logEntries, setLogEntries] = useState<EventLogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logSearch, setLogSearch] = useState("");
  const [logFrom, setLogFrom] = useState("");
  const [logTo, setLogTo] = useState("");
  const [logApplied, setLogApplied] = useState<EventLogFilter>({ limit: 100 });
  const [exportPath, setExportPath] = useState("");
  const [exportResult, setExportResult] = useState<EventLogExport | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [copyDone, setCopyDone] = useState(false);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [nextSummary, nextRuns, nextEvents] = await Promise.all([
        businessIpc.audit.summary(),
        businessIpc.audit.runs(applied),
        businessIpc.audit.events(applied),
      ]);
      setSummary(nextSummary);
      setRuns(nextRuns);
      setEvents(nextEvents);
      setError(null);
    } catch (caught) {
      setError(localizedError(caught, t("business.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [applied, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (tab !== "log" || !isTauri()) return;
    let cancelled = false;
    setLogLoading(true);
    setCopyDone(false);
    businessIpc.eventLog
      .list(logApplied)
      .then((entries) => {
        if (!cancelled) {
          setLogEntries(entries);
          setLogError(null);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setLogError(localizedError(caught, t("audit.logFailed")));
        }
      })
      .finally(() => {
        if (!cancelled) setLogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, logApplied, t]);

  const applyFilters = () => {
    setApplied({
      from: from || undefined,
      to: to || undefined,
      status: runStatus || undefined,
      kind: category === "all" ? undefined : category,
      search: search.trim() || undefined,
      limit: 50,
    });
    setDetail(null);
  };

  const resetFilters = () => {
    setCategory("all");
    setRunStatus("");
    setFrom("");
    setTo("");
    setSearch("");
    setApplied({});
    setDetail(null);
  };

  const applyLogFilters = () => {
    setLogApplied({
      search: logSearch.trim() || undefined,
      from: logFrom || undefined,
      to: logTo || undefined,
      limit: 100,
    });
    setExportResult(null);
  };

  const exportLog = async () => {
    setExportBusy(true);
    try {
      setExportResult(await businessIpc.eventLog.export(exportPath.trim(), logApplied));
      setLogError(null);
    } catch (caught) {
      setLogError(localizedError(caught, t("audit.logExportFailed")));
    } finally {
      setExportBusy(false);
    }
  };

  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(logEntries, null, 2));
      setCopyDone(true);
      setLogError(null);
    } catch {
      setLogError(t("audit.logCopyFailed"));
    }
  };

  const openRun = async (id: string) => {
    if (detail?.run.id === id) {
      setDetail(null);
      return;
    }
    setDetailBusy(true);
    try {
      setDetail(await businessIpc.audit.run(id));
      setError(null);
    } catch (caught) {
      setError(localizedError(caught, t("audit.detailFailed")));
    } finally {
      setDetailBusy(false);
    }
  };

  const summaryItems = useMemo(
    () =>
      summary
        ? [
            { label: t("audit.totalRuns"), value: String(summary.runs) },
            { label: t("audit.runningRuns"), value: String(summary.runningRuns) },
            { label: t("audit.failedRuns"), value: String(summary.failedRuns) },
            { label: t("audit.deniedCalls"), value: String(summary.deniedCalls) },
            { label: t("audit.memories"), value: String(summary.memories) },
            { label: t("audit.candidateMemories"), value: String(summary.candidateMemories) },
            { label: t("audit.events"), value: String(summary.events) },
            { label: t("audit.lastEvent"), value: summary.lastEventAt ?? "" },
          ]
        : [],
    [summary, t],
  );

  return (
    <div className="mjb-page">
      <PageHeader title={t("audit.title")} description={t("audit.description")} />

      {!isTauri() ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : (
        <>
          <section className="mjb-section" aria-labelledby="audit-summary">
            <h2 id="audit-summary" className="mjb-section-title">{t("audit.summary")}</h2>
            {summaryItems.length > 0 && <MetadataList items={summaryItems} />}
          </section>

          <section className="mjb-section" aria-labelledby="audit-filters">
            <h2 id="audit-filters" className="mjb-section-title">{t("audit.filters")}</h2>
            <div className="mjb-business-form">
              <Field label={t("audit.category")}>
                <Select
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  options={[
                    { value: "all", label: t("audit.categoryAll") },
                    { value: "agent", label: t("audit.categoryAgent") },
                    { value: "memory", label: t("audit.categoryMemory") },
                    { value: "library", label: t("audit.categoryLibrary") },
                    { value: "restore", label: t("audit.categoryRestore") },
                    { value: "migration", label: t("audit.categoryMigration") },
                    { value: "backup", label: t("audit.categoryBackup") },
                  ]}
                />
              </Field>
              <Field label={t("audit.runStatus")}>
                <Select
                  value={runStatus}
                  onChange={(event) => setRunStatus(event.target.value)}
                  options={[
                    { value: "", label: t("audit.statusAll") },
                    { value: "running", label: t("audit.statusRunning") },
                    { value: "completed", label: t("audit.statusCompleted") },
                    { value: "failed", label: t("audit.statusFailed") },
                    { value: "cancelled", label: t("audit.statusCancelled") },
                  ]}
                />
              </Field>
              <Field label={t("audit.from")}>
                <Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
              </Field>
              <Field label={t("audit.to")}>
                <Input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
              </Field>
              <Field label={t("audit.search")}>
                <Input value={search} onChange={(event) => setSearch(event.target.value)} />
              </Field>
              <div className="mjb-business-toolbar">
                <Button variant="primary" onClick={applyFilters}>{t("audit.apply")}</Button>
                <Button variant="secondary" onClick={resetFilters}>{t("audit.reset")}</Button>
              </div>
            </div>
          </section>

          {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}

          <SegmentedControl
            label={t("audit.title")}
            value={tab}
            onChange={setTab}
            options={[
              { value: "runs", label: t("audit.tabRuns") },
              { value: "events", label: t("audit.tabEvents") },
              { value: "log", label: t("audit.tabLog") },
            ]}
          />

          {loading ? (
            <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
          ) : tab === "runs" ? (
            <section className="mjb-section" aria-labelledby="audit-runs">
              <h2 id="audit-runs" className="mjb-section-title">{t("audit.tabRuns")}</h2>
              {runs.length === 0 ? (
                <p className="mjb-business-muted">{t("audit.emptyRuns")}</p>
              ) : (
                <List
                  label={t("audit.tabRuns")}
                  items={runs.map((run) => ({
                    id: run.id,
                    content: (
                      <div className="mjb-business-row">
                        <div className="mjb-business-main">
                      <strong>{run.id}</strong>
                          <p className="mjb-business-muted">
                            {statusLabel(t, run.status)} · {run.createdAt}
                            {run.modelProviderId && ` · ${run.modelProviderId}/${run.modelName}`}
                          </p>
                          <p className="mjb-business-muted">
                            {t("audit.toolCalls")}: {run.toolCallCount} · {t("audit.okCalls")}:{" "}
                            {run.okCount} · {t("audit.deniedCalls")}: {run.deniedCount} ·{" "}
                            {t("audit.errorCalls")}: {run.errorCount}
                          </p>
                          {run.stale && (
                            <p className="mjb-note" data-tone="warning">
                              {t("audit.staleRun")}
                            </p>
                          )}
                        </div>
                        <div className="mjb-business-actions">
                          <Button
                            size="sm"
                            loading={detailBusy && detail?.run.id !== run.id}
                            onClick={() => void openRun(run.id)}
                          >
                            {detail?.run.id === run.id ? t("audit.hideDetail") : t("audit.showDetail")}
                          </Button>
                        </div>
                      </div>
                    ),
                  }))}
                />
              )}

              {detail && (
                <div className="mjb-business-result" aria-live="polite">
                  <h3 className="mjb-section-title">{t("audit.detail")}</h3>
                  <MetadataList
                    items={[
                      { label: "id", value: detail.run.id, mono: true },
                      { label: t("business.statusName"), value: statusLabel(t, detail.run.status) },
                      { label: "provider", value: detail.run.modelProviderId, mono: true },
                      { label: "model", value: detail.run.modelName, mono: true },
                      { label: t("audit.createdAt"), value: detail.run.createdAt },
                    ]}
                  />
                  <h3 className="mjb-section-title">{t("audit.toolCalls")}</h3>
                  {detail.calls.length === 0 ? (
                    <p className="mjb-business-muted">{t("audit.noCalls")}</p>
                  ) : (
                    <table className="mjb-ui-table">
                      <caption className="mjb-ui-visually-hidden">{t("audit.toolCalls")}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t("audit.tool")}</th>
                          <th scope="col">{t("business.statusName")}</th>
                          <th scope="col">{t("audit.code")}</th>
                          <th scope="col">{t("audit.evidence")}</th>
                          <th scope="col">{t("audit.time")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.calls.map((call) => (
                          <tr key={call.id}>
                            <td>{call.toolName}</td>
                            <td>{statusLabel(t, call.status)}</td>
                            <td>{call.denialCode ?? call.errorCode ?? ""}</td>
                            <td>{call.evidenceCount}</td>
                            <td>{call.createdAt}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <h3 className="mjb-section-title">{t("audit.relatedMemories")}</h3>
                  {detail.memories.length === 0 ? (
                    <p className="mjb-business-muted">{t("audit.noMemories")}</p>
                  ) : (
                    <List
                      label={t("audit.relatedMemories")}
                      items={detail.memories.map((memory) => ({
                        id: memory.id,
                        content: (
                          <div className="mjb-business-main">
                            <strong>{memory.id}</strong>
                            <p className="mjb-business-muted">
                              {memoryLayerLabel(t, memory.layer)} · {memory.kind} · {statusLabel(t, memory.status)} ·{" "}
                              {t("audit.evidence")}: {memory.evidenceCount} · {memory.updatedAt}
                            </p>
                          </div>
                        ),
                      }))}
                    />
                  )}
                  {detail.recommendation && (
                    <>
                      <h3 className="mjb-section-title">{t("audit.recommendation")}</h3>
                      <p>{detail.recommendation.targetId}</p>
                      <p className="mjb-business-muted">
                        {detail.recommendation.kind} · {statusLabel(t, detail.recommendation.status)}
                      </p>
                    </>
                  )}
                </div>
              )}
            </section>
          ) : tab === "log" ? (
            <section className="mjb-section" aria-labelledby="audit-log">
              <h2 id="audit-log" className="mjb-section-title">{t("audit.tabLog")}</h2>
              <p className="mjb-business-muted">{t("audit.logDescription")}</p>
              <div className="mjb-business-form">
                <Field label={t("audit.logSearch")}>
                  <Input value={logSearch} onChange={(event) => setLogSearch(event.target.value)} />
                </Field>
                <Field label={t("audit.from")}>
                  <Input type="date" value={logFrom} onChange={(event) => setLogFrom(event.target.value)} />
                </Field>
                <Field label={t("audit.to")}>
                  <Input type="date" value={logTo} onChange={(event) => setLogTo(event.target.value)} />
                </Field>
                <div className="mjb-business-toolbar">
                  <Button variant="primary" onClick={applyLogFilters}>{t("audit.apply")}</Button>
                  <Button variant="secondary" disabled={logEntries.length === 0} onClick={() => void copyLog()}>
                    {copyDone ? t("audit.logCopied") : t("audit.logCopy")}
                  </Button>
                </div>
              </div>
              <div className="mjb-business-form">
                <Field label={t("audit.logExportPath")} hint={t("audit.logExportHint")}>
                  <Input value={exportPath} onChange={(event) => setExportPath(event.target.value)} />
                </Field>
                <div className="mjb-business-toolbar">
                  <Button
                    variant="secondary"
                    loading={exportBusy}
                    disabled={!exportPath.trim()}
                    onClick={() => void exportLog()}
                  >
                    {t("audit.logExport")}
                  </Button>
                </div>
              </div>
              {logError && <p className="mjb-note" data-tone="danger" role="alert">{logError}</p>}
              {exportResult && (
                <MetadataList
                  items={[
                    { label: t("audit.logExportPath"), value: exportResult.path, mono: true },
                    { label: t("audit.logBytes"), value: String(exportResult.bytes) },
                    { label: t("audit.logCount"), value: String(exportResult.count) },
                    { label: "SHA-256", value: exportResult.sha256, mono: true },
                  ]}
                />
              )}
              {logLoading ? (
                <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
              ) : logEntries.length === 0 ? (
                <p className="mjb-business-muted">{t("audit.logEmpty")}</p>
              ) : (
                <List
                  label={t("audit.tabLog")}
                  items={logEntries.map((entry) => ({
                    id: entry.id,
                    content: (
                      <div className="mjb-business-main">
                        <strong>{entry.event}</strong>
                        <p className="mjb-business-muted">{entry.createdAt}</p>
                        <pre className="mjb-report-body">
                          {JSON.stringify(entry.meta, null, 2).slice(0, 800)}
                        </pre>
                      </div>
                    ),
                  }))}
                />
              )}
            </section>
          ) : (
            <section className="mjb-section" aria-labelledby="audit-events">
              <h2 id="audit-events" className="mjb-section-title">{t("audit.tabEvents")}</h2>
              {events.length === 0 ? (
                <p className="mjb-business-muted">{t("audit.emptyEvents")}</p>
              ) : (
                <List
                  label={t("audit.tabEvents")}
                  items={events.map((event) => ({
                    id: event.id,
                    content: (
                      <div className="mjb-business-main">
                        <strong>{event.kind}</strong>
                        <p className="mjb-business-muted">
                          {event.subjectKind} · {event.subjectId} · {event.createdAt}
                        </p>
                        {detailItems(event.detail).length > 0 && (
                          <MetadataList items={detailItems(event.detail)} />
                        )}
                      </div>
                    ),
                  }))}
                />
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
