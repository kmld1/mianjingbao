import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { localizedError, useI18n } from "@/i18n";
import { businessIpc, isTauri, type HistoryRecord } from "@/services/ipc";

type Filter = "all" | "analysis" | "interview" | "training";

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
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : records.length === 0 ? (
        <EmptyState title={t("business.historyEmpty")} description={t("business.historyDescription")} />
      ) : (
        groups.map(([day, items]) => (
          <section className="mjb-section" key={day} aria-labelledby={`history-${day}`}>
            <h2 id={`history-${day}`} className="mjb-section-title">{day}</h2>
            <ul className="mjb-ui-list">
              {items.map((record) => (
                <li className="mjb-ui-list-item" key={record.id}>
                  <div>
                    <strong>{record.title}</strong>
                    <p className="mjb-business-muted">
                      {record.recordType} · {new Date(record.createdAt).toLocaleString(locale)} · {record.score} / 100
                    </p>
                    {record.summary && <p className="mjb-business-muted">{record.summary}</p>}
                  </div>
                  {record.analysisId && (
                    <Link className="mjb-ui-button" data-variant="secondary" to={`/analysis/${record.analysisId}`}>
                      {t("business.tabAnalysis")}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}