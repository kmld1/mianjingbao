import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, Circle, Minus } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { EmptyState } from "@/components/ui/empty-state";
import { localizedError, useI18n } from "@/i18n";
import { businessIpc, ipc, isTauri } from "@/services/ipc";
import "./workbench-page.css";

const stepIcons = { pending: Circle, done: Check, skipped: Minus };
const recordLabels: Record<string, string> = {
  analysis: "business.tabAnalysis",
  interview: "business.interviewTitle",
  training: "business.trainingTitle",
};

export function WorkbenchPage() {
  const { t, locale } = useI18n();
  const native = isTauri();
  const health = useQuery({ queryKey: ["health"], queryFn: () => ipc.health(), enabled: native });
  const info = useQuery({ queryKey: ["app-info"], queryFn: () => ipc.appInfo(), enabled: native });
  const library = useQuery({
    queryKey: ["library-status"],
    queryFn: () => businessIpc.library.status(),
    enabled: native,
  });
  const history = useQuery({
    queryKey: ["history", "recent"],
    queryFn: () => businessIpc.history.list(undefined, 6),
    enabled: native,
  });
  const mission = useQuery({
    queryKey: ["mission", "today"],
    queryFn: () => businessIpc.mission.today(),
    enabled: native,
  });
  const suggestion = useQuery({
    queryKey: ["career", "daily"],
    queryFn: () => businessIpc.career.dailySuggestion(),
    enabled: native,
  });
  const counts = library.data?.counts;
  const today = mission.data;

  return (
    <div className="mjb-page mjb-workbench">
      <PageHeader
        title={t("pages.workbench.title")}
        description={t("pages.workbench.description")}
        actions={native && (
          <Link className="mjb-ui-button" data-variant="primary" to="/analysis">
            {t("nav.rolePreparation")}
            <ArrowRight size={14} aria-hidden />
          </Link>
        )}
      />
      {!native ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : (
        <>
          {library.data?.sourceDiverged && (
            <p className="mjb-note" data-tone="warning" role="alert">{t("business.sourceDiverged")}</p>
          )}
          <div className="mjb-workbench-grid">
            <div className="mjb-workbench-document">
              <section aria-labelledby="workbench-mission">
                <div className="mjb-workbench-section-heading">
                  <h2 id="workbench-mission">{t("nav.mission")}</h2>
                  <Link className="mjb-ui-button" data-variant="link" data-size="sm" to="/mission">
                    {today ? t("business.missionView") : t("business.missionGenerate")}
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
                {mission.isLoading ? (
                  <p className="mjb-workbench-status" aria-busy="true">{t("common.loading")}</p>
                ) : mission.isError ? (
                  <p className="mjb-note" data-tone="danger" role="alert">
                    {localizedError(mission.error, t("business.loadFailed"))}
                  </p>
                ) : today ? (
                  <>
                    <div className="mjb-workbench-mission-title">
                      <h3>{today.title}</h3>
                      <span><time dateTime={today.date}>{today.date}</time> <strong>{today.completion}%</strong></span>
                    </div>
                    <progress className="mjb-workbench-progress" max={100} value={today.completion} aria-label={t("nav.mission")} />
                    <ul className="mjb-workbench-rows">
                      {today.steps.slice(0, 4).map((step) => {
                        const Status = stepIcons[step.status];
                        return (
                          <li className="mjb-workbench-step" key={step.id} data-status={step.status}>
                            <Status size={15} aria-hidden />
                            <div>
                              <strong>{step.title}</strong>
                              {step.description && <p>{step.description}</p>}
                            </div>
                            <span className="mjb-workbench-status">{t(`business.missionStatus_${step.status}`)}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : (
                  <p className="mjb-workbench-status">{t("business.missionEmptyDescription")}</p>
                )}
              </section>

              <section aria-labelledby="workbench-recent">
                <div className="mjb-workbench-section-heading">
                  <h2 id="workbench-recent">{t("business.workbenchRecent")}</h2>
                  <Link className="mjb-ui-button" data-variant="link" data-size="sm" to="/history">
                    {t("nav.history")}
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
                {history.isLoading ? (
                  <p className="mjb-workbench-status" aria-busy="true">{t("common.loading")}</p>
                ) : history.isError ? (
                  <p className="mjb-note" data-tone="danger" role="alert">
                    {localizedError(history.error, t("business.loadFailed"))}
                  </p>
                ) : history.data?.length ? (
                  <ul className="mjb-workbench-rows">
                    {history.data.map((record) => {
                      const typeLabel = Object.hasOwn(recordLabels, record.recordType) ? recordLabels[record.recordType] : undefined;
                      return (
                        <li className="mjb-workbench-record" key={record.id}>
                        <div>
                          {record.analysisId ? (
                            <Link className="mjb-workbench-record-link" to={`/analysis/${record.analysisId}`}>
                              {record.title}
                            </Link>
                          ) : <strong>{record.title}</strong>}
                          <p>
                            {typeLabel ? t(typeLabel) : record.recordType}
                            <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleString(locale)}</time>
                          </p>
                        </div>
                        <span className="mjb-workbench-score">{record.score} / 100</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="mjb-workbench-status">{t("business.historyEmpty")}</p>
                )}
              </section>
            </div>

            <aside className="mjb-workbench-reference">
              <section aria-labelledby="workbench-coach">
                <div className="mjb-workbench-section-heading">
                  <h2 id="workbench-coach">{t("business.dailyCoachTitle")}</h2>
                </div>
                {suggestion.isLoading ? (
                  <p className="mjb-workbench-status" aria-busy="true">{t("common.loading")}</p>
                ) : suggestion.isError ? (
                  <p className="mjb-note" data-tone="danger" role="alert">
                    {localizedError(suggestion.error, t("business.loadFailed"))}
                  </p>
                ) : suggestion.data ? (
                  <p>{suggestion.data.reason}</p>
                ) : (
                  <p className="mjb-workbench-status">{t("business.dailyCoachEmpty")}</p>
                )}
                <Link className="mjb-ui-button" data-variant="link" data-size="sm" to="/growth">
                  {t("business.dailyCoachOpen")}
                  <ArrowRight size={14} aria-hidden />
                </Link>
              </section>

              <section aria-labelledby="workbench-counts">
                <div className="mjb-workbench-section-heading">
                  <h2 id="workbench-counts">{t("business.workbenchCounts")}</h2>
                  <Link className="mjb-ui-button" data-variant="link" data-size="sm" to="/library">
                    {t("nav.library")}
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
                {library.isLoading ? (
                  <p className="mjb-workbench-status" aria-busy="true">{t("common.loading")}</p>
                ) : counts ? (
                  <MetadataList items={[
                    { label: t("business.countResumes"), value: String(counts.resumes) },
                    { label: t("business.countJds"), value: String(counts.jobDescriptions) },
                    { label: t("business.countAnalyses"), value: String(counts.analyses) },
                    { label: t("business.countInterviews"), value: String(counts.interviews) },
                    { label: t("business.countTraining"), value: String(counts.trainingTasks) },
                    { label: t("business.countReports"), value: String(counts.reports) },
                  ]} />
                ) : (
                  <p className="mjb-note" data-tone="danger" role="alert">
                    {localizedError(library.error, t("business.loadFailed"))}
                  </p>
                )}
              </section>

              <details className="mjb-workbench-runtime">
                <summary>{t("business.workbenchRuntime")}</summary>
                <MetadataList items={[
                  { label: t("settings.appVersion"), value: info.data?.version ?? (info.isError ? t("business.loadFailed") : t("common.loading")), mono: true },
                  {
                    label: t("settings.platform"),
                    value: info.data ? `${info.data.platform} ${info.data.arch}` : info.isError ? t("business.loadFailed") : t("common.loading"),
                  },
                  { label: t("settings.healthStatus"), value: health.data?.status ?? (health.isError ? t("business.loadFailed") : t("common.loading")) },
                  { label: t("settings.checkedAt"), value: health.data?.checkedAt ?? (health.isError ? t("business.loadFailed") : t("common.loading")), mono: true },
                ]} />
              </details>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
