import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { EmptyState } from "@/components/ui/empty-state";
import { localizedError, useI18n } from "@/i18n";
import { businessIpc, ipc, isTauri } from "@/services/ipc";

/**
 * 工作台：真实资料库概览与最近记录。无数据时展示空态，不伪造分数或成长指标。
 */
export function WorkbenchPage() {
  const { t } = useI18n();
  const health = useQuery({ queryKey: ["health"], queryFn: () => ipc.health(), enabled: isTauri() });
  const info = useQuery({ queryKey: ["app-info"], queryFn: () => ipc.appInfo(), enabled: isTauri() });
  const library = useQuery({
    queryKey: ["library-status"],
    queryFn: () => businessIpc.library.status(),
    enabled: isTauri(),
  });
  const history = useQuery({
    queryKey: ["history", "recent"],
    queryFn: () => businessIpc.history.list(undefined, 6),
    enabled: isTauri(),
  });
  const mission = useQuery({
    queryKey: ["mission", "today"],
    queryFn: () => businessIpc.mission.today(),
    enabled: isTauri(),
  });
  const suggestion = useQuery({
    queryKey: ["career", "daily"],
    queryFn: () => businessIpc.career.dailySuggestion(),
    enabled: isTauri(),
  });

  if (!isTauri()) {
    return (
      <div className="mjb-page">
        <PageHeader title={t("pages.workbench.title")} description={t("pages.workbench.description")} />
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      </div>
    );
  }

  const counts = library.data?.counts;

  return (
    <div className="mjb-page">
      <PageHeader title={t("pages.workbench.title")} description={t("pages.workbench.description")} />

      <section className="mjb-section" aria-labelledby="workbench-counts">
        <h2 id="workbench-counts" className="mjb-section-title">{t("business.workbenchCounts")}</h2>
        {library.isLoading ? (
          <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
        ) : counts ? (
          <MetadataList
            items={[
              { label: t("business.countResumes"), value: String(counts.resumes) },
              { label: t("business.countJds"), value: String(counts.jobDescriptions) },
              { label: t("business.countAnalyses"), value: String(counts.analyses) },
              { label: t("business.countInterviews"), value: String(counts.interviews) },
              { label: t("business.countTraining"), value: String(counts.trainingTasks) },
              { label: t("business.countReports"), value: String(counts.reports) },
            ]}
          />
        ) : (
          <p className="mjb-note" data-tone="danger" role="alert">
            {localizedError(library.error, t("business.loadFailed"))}
          </p>
        )}
        {library.data?.sourceDiverged && (
          <p className="mjb-note" data-tone="warning" role="alert">{t("business.sourceDiverged")}</p>
        )}
      </section>

      <section className="mjb-section" aria-labelledby="workbench-mission">
        <div className="mjb-mission-heading">
          <h2 id="workbench-mission" className="mjb-section-title">
            {t("nav.mission")}
          </h2>
          <Link className="mjb-ui-button" data-variant="secondary" to="/mission">
            {mission.data ? t("business.missionView") : t("business.missionGenerate")}
          </Link>
        </div>
        {mission.isLoading ? (
          <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
        ) : mission.data ? (
          <>
            <p className="mjb-note">
              {mission.data.title} · {mission.data.completion}% · {mission.data.date}
            </p>
            <ul className="mjb-ui-list">
              {mission.data.steps.slice(0, 4).map((step) => (
                <li className="mjb-ui-list-item" key={step.id}>
                  <div>
                    <strong>{step.title}</strong>
                    <p className="mjb-business-muted">
                      {t(`business.missionStatus_${step.status}`)}
                      {step.description ? ` · ${step.description}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mjb-note">{t("business.missionEmptyDescription")}</p>
        )}
      </section>

      <section className="mjb-section" aria-labelledby="workbench-coach">
        <h2 id="workbench-coach" className="mjb-section-title">
          {t("business.dailyCoachTitle")}
        </h2>
        {suggestion.isLoading ? (
          <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
        ) : suggestion.data ? (
          <p>{suggestion.data.reason}</p>
        ) : (
          <p className="mjb-note">{t("business.dailyCoachEmpty")}</p>
        )}
        <Link className="mjb-ui-button" data-variant="secondary" to="/growth">
          {t("business.dailyCoachOpen")}
        </Link>
      </section>

      <section className="mjb-section" aria-labelledby="workbench-recent">
        <h2 id="workbench-recent" className="mjb-section-title">{t("business.workbenchRecent")}</h2>
        {history.data && history.data.length > 0 ? (
          <ul className="mjb-ui-list">
            {history.data.map((record) => (
              <li className="mjb-ui-list-item" key={record.id}>
                <div>
                  <strong>{record.title}</strong>
                  <p className="mjb-business-muted">
                    {record.recordType} · {new Date(record.createdAt).toLocaleString()} · {record.score} / 100
                  </p>
                </div>
                {record.analysisId && (
                  <Link className="mjb-ui-button" data-variant="secondary" to={`/analysis/${record.analysisId}`}>
                    {t("business.tabAnalysis")}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={t("business.historyEmpty")} description={t("business.historyDescription")} />
        )}
      </section>

      <section className="mjb-section" aria-labelledby="skeleton-title">
        <h2 id="skeleton-title" className="mjb-section-title">{t("placeholder.skeletonTitle")}</h2>
        <MetadataList
          items={[
            { label: t("settings.appVersion"), value: info.data?.version ?? t("common.loading"), mono: true },
            {
              label: t("settings.platform"),
              value: info.data ? `${info.data.platform} · ${info.data.arch}` : t("common.loading"),
            },
            { label: t("settings.healthStatus"), value: health.data ? health.data.status : t("common.loading") },
            { label: t("settings.checkedAt"), value: health.data?.checkedAt ?? t("common.loading"), mono: true },
          ]}
        />
      </section>
    </div>
  );
}