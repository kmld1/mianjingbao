import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, Clock3 } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading-state";
import { localizedError, useI18n } from "@/i18n";
import { businessIpc, extendedIpc, isTauri, type HistoryRecord } from "@/services/ipc";
import { CasePicker, EvidenceLinks, reason } from "@/coach/recommendation";
import { useCoach } from "@/coach/use-coach";
import "./workbench-page.css";

export function historyLink(record: HistoryRecord) {
  const detail = record.detail && typeof record.detail === "object"
    ? record.detail as Record<string, unknown> : {};
  if (record.analysisId) return "/analysis/" + encodeURIComponent(record.analysisId);
  if (typeof detail.sessionId === "string") return "/interview/" + encodeURIComponent(detail.sessionId);
  if (typeof detail.taskId === "string") return "/training/" + encodeURIComponent(detail.taskId);
  return "/history?record=" + encodeURIComponent(record.id);
}

export function WorkbenchPage() {
  const {t, locale} = useI18n();
  const en = locale === "en";
  const native = isTauri();
  const coach = useCoach();
  const {data: view, role} = coach;
  const recent = useQuery({
    queryKey: ["workbench", view?.libraryId], enabled: native && !!view,
    staleTime: 0, refetchOnMount: "always",
    queryFn: async () => {
      const [library, history, sessions, ai, mission] = await Promise.all([
        businessIpc.library.status(), businessIpc.history.list(undefined, 6),
        extendedIpc.interviews.list(), businessIpc.ai.settings(), businessIpc.mission.today(),
      ]);
      return {library, history, sessions, ai, mission};
    },
  });
  const {library, history, sessions, ai, mission} = recent.data ?? {};
  const active = sessions?.find(s => ["active", "paused"].includes(s.status) && (!role || role.id === s.caseId));
  const pending = view?.pending;
  const waiting = pending && new Date(pending.dueAt).getTime() > Date.now();
  const plan = view?.enabled && view.plan.nextQuestion ? view.plan : undefined;
  const hasModel = ai?.providers.some(p => p.enabled);
  const first = !role && !active;
  let next = {
    title: t("desktop.startWithAResumeAnd"),
    guide: t("desktop.checkTheExtractedTextThen"),
    url: "/analysis", action: t("desktop.prepareARole"),
  };
  if (active) next = {
    title: active.targetRole + " · " + (t("desktop.round")) + Math.min(active.currentRound + 1, active.totalRounds) + " / " + active.totalRounds,
    guide: t("desktop.pickUpWhereYouLeft"),
    url: "/mock-interview?session=" + encodeURIComponent(active.id), action: t("desktop.continueInterview"),
  };
  else if (pending && !waiting) next = {
    title: pending.question, guide: pending.goal,
    url: "/training-center?task=" + encodeURIComponent(pending.id), action: pending.parentId ? (t("desktop.tryANewQuestion")) : (t("desktop.practiceThisAnswer")),
  };
  else if (role && !hasModel) next = {
    title: t("desktop.chooseAModelForThis"),
    guide: t("desktop.useALocalServiceOr"),
    url: "/settings", action: t("desktop.setUpModel"),
  };
  else if (role && plan && plan.state === "spaced" && Date.parse(plan.dueAt) > Date.now()) next = {
    title: t("desktop.reviewTheTwoAnswers"),
    guide: reason(plan, en), url: "/growth", action: t("desktop.compareAnswers"),
  };
  else if (role) next = {
    title: plan?.nextQuestion || (t("desktop.practiceARealProjectExample")),
    guide: plan ? reason(plan, en) : (t("desktop.startWithYourResponsibilitiesThen")),
    url: "/mock-interview", action: t("desktop.prepareInterview"),
  };
  return <div className="mjb-page mjb-workbench">
    <PageHeader title={t("pages.workbench.title")} actions={<CasePicker coach={coach} />} />
    {!native ? <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      : coach.error || recent.isError ? <p className="mjb-note" data-tone="danger" role="alert">
        {coach.error || localizedError(recent.error, t("business.loadFailed"))} <Link to="/library">{t("nav.library")}</Link>
      </p> : !view || !library ? <LoadingState /> : <>
        {library.sourceDiverged && <p className="mjb-note" data-tone="warning" role="alert">{t("business.sourceDiverged")}</p>}
        <section className="mjb-next-step" aria-labelledby="mjb-next-title">
          <div className="mjb-workbench-section-heading">
            <span>{first ? (t("desktop.gettingStarted")) : (t("desktop.upNext"))}</span>
            <Link to="/mission">{mission?.title || t("nav.mission")} <ChevronRight size={14} aria-hidden /></Link>
          </div>
          <h2 id="mjb-next-title">{next.title}</h2>
          <p>{next.guide}</p>
          {!active && (!pending || waiting) && <EvidenceLinks view={view} />}
          <div className="mjb-business-toolbar">
            <Link className="mjb-ui-button" data-variant="primary" to={next.url}>{next.action}<ArrowRight size={15} aria-hidden /></Link>
            {first ? <>
              <Link to="/sample">{t("desktop.exploreAnOfflineExample")}</Link>
              <Link to="/settings">{t("desktop.modelSettings")}</Link>
            </> : <Link to="/growth">{t("desktop.coachMemory")}</Link>}
          </div>
          {waiting && <Link className="mjb-scheduled" to={"/training-center?task=" + encodeURIComponent(pending.id)}>
            {new Date(pending.dueAt).toLocaleString(locale)} · {pending.goal}
          </Link>}
        </section>
        <section aria-labelledby="workbench-recent">
          <div className="mjb-workbench-section-heading">
            <h2 id="workbench-recent"><Clock3 />{t("business.workbenchRecent")}</h2>
            <Link to="/history">{t("nav.history")} <ChevronRight size={14} aria-hidden /></Link>
          </div>
          {history?.length ? history.map(record =>
            <Link className="mjb-recent-link" key={record.id} to={historyLink(record)}>
              <span>{record.title}</span>
              <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleDateString(locale)}</time>
              <ChevronRight size={14} aria-hidden />
            </Link>) : <p className="mjb-workbench-empty">{t("business.historyEmpty")}</p>}
        </section>
      </>}
  </div>;
}
