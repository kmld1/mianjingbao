import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { DataTable } from "@/components/ui/data-table";
import { LoadingState } from "@/components/ui/loading-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { localizedError, useI18n } from "@/i18n";
import { businessIpc, isTauri, type HistoryRecord } from "@/services/ipc";

type Filter = "all" | "analysis" | "interview" | "training";
const recordTypes: Record<string, string> = {
  analysis: "business.tabAnalysis",
  interview: "business.interviewTitle",
  training: "business.trainingTitle",
};

export function HistoryPage() {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<Filter>("all");
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await businessIpc.history.list(filter === "all" ? undefined : filter, 300);
      setRecords(list);
      setError(null);
    } catch (caught) {
      setError(localizedError(caught, t("business.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [filter, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const map = new Map<string, HistoryRecord[]>();
    for (const record of records) {
      const day = record.createdAt.slice(0, 10);
      const bucket = map.get(day) ?? [];
      bucket.push(record);
      map.set(day, bucket);
    }
    return [...map.entries()];
  }, [records]);

  return (
    <div className="mjb-page">
      <PageHeader title={t("business.historyTitle")} description={t("business.historyDescription")} />

      <SegmentedControl
        label={t("business.historyTitle")}
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: t("business.all") },
          { value: "analysis", label: t("business.tabAnalysis") },
          { value: "interview", label: t("business.interviewTitle") },
          { value: "training", label: t("business.trainingTitle") },
        ]}
      />

      {error && (
        <p className="mjb-note" data-tone="danger" role="alert">
          {error}{" "}
          <button type="button" className="mjb-ui-button" data-variant="link" data-size="sm" onClick={() => void load()}>
            {t("common.retry")}
          </button>
        </p>
      )}

      {loading ? (
        <LoadingState />
      ) : records.length === 0 ? (
        <EmptyState title={t("business.historyEmpty")} description={t("business.historyDescription")} />
      ) : (
        groups.map(([day, items]) => (
          <section className="mjb-section" key={day} aria-labelledby={`history-${day}`}>
            <h2 id={`history-${day}`} className="mjb-section-title">{day}</h2>
            <DataTable caption={`${t("business.historyTitle")} · ${day}`} rows={items} getRowKey={(record) => record.id}
              columns={[
                { key: "title", header: t("business.title"), render: (record) => <>
                  <strong>{record.title}</strong>
                  {record.summary && <p className="mjb-business-muted">{record.summary}</p>}
                </> },
                { key: "type", header: t("table.type"), render: (record) =>
                  Object.hasOwn(recordTypes, record.recordType) ? t(recordTypes[record.recordType]) : record.recordType },
                { key: "time", header: t("audit.time"), render: (record) =>
                  <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</time> },
                { key: "score", header: t("table.score"), render: (record) => <span className="mjb-number">{record.score} / 100</span> },
                { key: "actions", header: t("table.actions"), render: (record) => record.analysisId &&
                  <Link className="mjb-ui-button" data-variant="ghost" data-size="sm" to={`/analysis/${record.analysisId}`}>
                    {t("business.tabAnalysis")}
                  </Link> },
              ]}
            />
          </section>
        ))
      )}
    </div>
  );
}
