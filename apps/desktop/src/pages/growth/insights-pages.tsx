import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { ErrorFeedback } from "@/components/ui/error-state";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { MetadataList } from "@/components/ui/metadata-list";
import { PageHeader } from "@/components/ui/page-header";
import { useI18n } from "@/i18n";
import { businessIpc, type InsightRange } from "@/services/ipc";
import "./insights-pages.css";

type Load<T> = (range: InsightRange, page: number) => Promise<T>;
type Filters = { range: InsightRange; page: number };

function useInsights<T>(load: Load<T>) {
  const [filters, setFilters] = useState<Filters>({ range: null, page: 0 });
  const [request, setRequest] = useState(0);
  const [response, setResponse] = useState<{ request: number; data?: T }>();
  useEffect(() => {
    let current = true;
    void load(filters.range, filters.page).then(
      (data) => { if (current) setResponse({ request, data }); },
      () => { if (current) setResponse({ request }); },
    );
    return () => { current = false; };
  }, [load, request, filters]);
  const update = (next: Filters) => {
    setFilters(next);
    setRequest((value) => value + 1);
  };
  return {
    ...filters,
    data: response?.request === request ? response.data : undefined,
    pending: response?.request !== request,
    changeRange: (range: InsightRange) => update({ range, page: 0 }),
    changePage: (page: number) => update({ ...filters, page }),
    retry: () => setRequest((value) => value + 1),
  };
}

function ReportLayout({ view, range, changeRange, pending, failed, retry, children }: {
  view: "activity" | "progress";
  range: InsightRange;
  changeRange: (range: InsightRange) => void;
  pending: boolean;
  failed: boolean;
  retry: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="mjb-page">
      <PageHeader title={t(`insights.${view}Title`)} description={t(`insights.${view}Description`)} actions={
        <Link to="/growth" className="mjb-ui-button" data-variant="ghost">{t("nav.growth")}</Link>
      } />
      <div className="mjb-insight-filters">
        <Field label={t("insights.range")}>
          <Select
            value={String(range ?? "")}
            options={[
              { value: "", label: t("insights.allTime") },
              { value: "30", label: t("insights.days30") },
              { value: "90", label: t("insights.days90") },
            ]}
            onChange={(event) => changeRange(event.target.value === "30" ? 30 : event.target.value === "90" ? 90 : null)}
          />
        </Field>
        <Button variant="ghost" onClick={retry} disabled={pending}>{t("insights.refresh")}</Button>
      </div>
      <div aria-busy={pending}>
        {pending && <p className="mjb-note" role="status">{t("insights.loading")}</p>}
        {failed && (
          <ErrorFeedback title={t("insights.loadFailed")} message={t("insights.loadFailedDetail")}
            retryLabel={t("insights.refresh")} onRetry={retry} />
        )}
        {children}
      </div>
    </div>
  );
}

function ArchiveNote({ invalid }: { invalid: number }) {
  const { t } = useI18n();
  return (
    <>
      <p className="mjb-note">{t("insights.archiveNote")}{" "}
        <Link to="/assets?view=legacy">{t("insights.openArchive")}</Link>
      </p>
      {invalid > 0 && <p className="mjb-note" role="status">
        {t("insights.invalidRecords")} <strong>{invalid}</strong>
      </p>}
    </>
  );
}

function Table({ label, headers, children }: { label: string; headers: string[]; children: ReactNode }) {
  return (
    <div className="mjb-insight-table" role="region" tabIndex={0} aria-label={label}>
      <table className="mjb-ui-table">
        <caption className="mjb-ui-visually-hidden">{label}</caption>
        <thead><tr>{headers.map((header) => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function ActivityPage() {
  const { t } = useI18n();
  const report = useInsights(businessIpc.assets.activityInsights);
  const { data } = report;
  return (
    <ReportLayout view="activity" {...report} failed={!report.pending && !data}>
      {data && <>
        <section className="mjb-section" aria-labelledby="insight-current-activity">
          <h2 className="mjb-section-title" id="insight-current-activity">{t("insights.currentActivity")}</h2>
          <p className="mjb-note">{t("insights.activityBasis")}</p>
          <MetadataList items={[
            { label: t("insights.segment"), value: data.segment ? t(`insights.segmentLabel.${data.segment}`) : t("insights.insufficient") },
            { label: t("insights.activeDays"), value: String(data.activeDays) },
            { label: t("insights.reviews"), value: String(data.reviews) },
            { label: t("insights.drills"), value: String(data.drills) },
            { label: t("insights.interviews"), value: String(data.interviews) },
            { label: t("insights.firstActivity"), value: data.firstRecordedDay ?? t("insights.unknown") },
            { label: t("insights.lastActivity"), value: data.lastRecordedDay ?? t("insights.unknown") },
          ]} />
        </section>
        <section className="mjb-section" aria-labelledby="insight-returns">
          <h2 className="mjb-section-title" id="insight-returns">{t("insights.returns")}</h2>
          <p className="mjb-note">{t("insights.returnBasis")}</p>
          <MetadataList items={data.returns.map((row) => ({
            label: t(`insights.returnDay${row.day}`),
            value: t(`insights.${row.status}`),
          }))} />
        </section>
        <section className="mjb-section" aria-labelledby="insight-archive">
          <h2 className="mjb-section-title" id="insight-archive">{t("insights.activityArchive")}</h2>
          <ArchiveNote invalid={data.invalidArchiveRecords} />
          {data.archivedSegments.length === 0 ? <p>{t("insights.noSegments")}</p> :
            <Table label={t("insights.segmentHistory")} headers={[t("insights.date"), t("insights.segment")]}>
              {data.archivedSegments.map((row) =>
                <tr key={`${row.day}-${row.segment}`}><td>{row.day}</td><td>{t(`insights.segmentLabel.${row.segment}`)}</td></tr>,
              )}
            </Table>}
          {data.archivedActivity.length === 0 ? <p>{t("insights.noEvents")}</p> :
            <Table label={t("insights.eventHistory")} headers={[t("insights.date"), t("insights.event"), t("insights.count")]}>
              {data.archivedActivity.map((row) =>
                <tr key={`${row.day}-${row.eventType}`}><td>{row.day}</td>
                  <td>{t(`insights.eventLabel.${row.eventType}`)}</td><td>{row.count}</td></tr>,
              )}
            </Table>}
        </section>
      </>}
    </ReportLayout>
  );
}

export function ProgressPage() {
  const { t, locale } = useI18n();
  const report = useInsights(businessIpc.assets.progressInsights);
  const { data, page, changePage } = report;
  const number = (value: number | null) => value == null ? t("insights.unknown") : value.toLocaleString(locale);
  return (
    <ReportLayout view="progress" {...report} failed={!report.pending && !data}>
      {data && <>
        <section className="mjb-section" aria-labelledby="insight-milestones">
          <h2 className="mjb-section-title" id="insight-milestones">{t("insights.milestones")}</h2>
          <p className="mjb-note">{t("insights.milestoneBasis")}</p>
          <Table label={t("insights.milestones")} headers={[
            t("insights.achievement"), t("insights.progress"), t("insights.unlockedOn"), t("insights.archivedUnlock"),
          ]}>
            {data.achievements.map((row) => <tr key={row.id}>
              <th scope="row">{t(`insights.milestoneLabel.${row.id}`)}</th>
              <td>{row.progress} / {row.target}</td>
              <td>{row.unlockedOn ?? t("insights.locked")}</td>
              <td>{row.archivedUnlock ?? t("insights.noArchive")}</td>
            </tr>)}
          </Table>
        </section>
        <section className="mjb-section" aria-labelledby="insight-usage">
          <h2 className="mjb-section-title" id="insight-usage">{t("insights.usage")}</h2>
          <p className="mjb-note">{t("insights.usageBasis")}</p>
          {data.usage.length === 0 ? <p>{t("insights.noUsage")}</p> :
            <Table label={t("insights.usage")} headers={[
              t("insights.date"), t("insights.model"), t("insights.requests"),
              t("insights.tokensIn"), t("insights.tokensOut"), t("insights.tokensTotal"),
              t("insights.cost"), t("insights.status"),
            ]}>
              {data.usage.map((row) => <tr key={row.id}>
                <td><time dateTime={row.createdAt}>{row.createdAt}</time></td>
                <td>{row.model || t("insights.unknown")}
                  <small className="mjb-business-muted">{[row.providerId, row.taskType].filter(Boolean).join(" / ")}</small></td>
                <td>{number(row.requestCount)}</td><td>{number(row.promptTokens)}</td>
                <td>{number(row.completionTokens)}</td><td>{number(row.totalTokens)}</td>
                <td>{row.estimatedCostCny == null ? number(null) : new Intl.NumberFormat(locale, {
                  style: "currency", currency: "CNY", maximumSignificantDigits: 6,
                }).format(row.estimatedCostCny)}</td>
                <td>{t(`insights.usageStatus.${row.usageStatus}`)}
                  {!row.success && <small>{t("insights.requestFailed")}</small>}</td>
              </tr>)}
            </Table>}
          {(page > 0 || data.totalRecords > data.pageSize) && <div className="mjb-business-toolbar">
            <Button disabled={page === 0} onClick={() => changePage(page - 1)}>{t("insights.previous")}</Button>
            <span role="status">{page + 1} / {Math.max(1, Math.ceil(data.totalRecords / data.pageSize))}</span>
            <Button disabled={(page + 1) * data.pageSize >= data.totalRecords}
              onClick={() => changePage(page + 1)}>{t("insights.next")}</Button>
          </div>}
        </section>
        <section className="mjb-section" aria-labelledby="insight-legacy-usage">
          <h2 className="mjb-section-title" id="insight-legacy-usage">{t("insights.usageArchive")}</h2>
          <p className="mjb-note">{t("insights.historicalBasis")}</p>
          <ArchiveNote invalid={data.invalidArchiveRecords} />
          {data.archivedUsage.length === 0 ? <p>{t("insights.noHistoricalUsage")}</p> :
            <Table label={t("insights.usageArchive")} headers={[t("insights.month"), t("insights.historicalUses")]}>
              {data.archivedUsage.map((row) => <tr key={row.month}>
                <td>{row.month}</td>
                <td>{row.observedMin === row.observedMax ? number(row.observedMax) :
                  `${number(row.observedMin)}–${number(row.observedMax)}`}</td>
              </tr>)}
            </Table>}
        </section>
      </>}
    </ReportLayout>
  );
}
