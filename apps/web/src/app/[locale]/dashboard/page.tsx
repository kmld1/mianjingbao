"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  AlertTriangle, ArrowRight, Briefcase, ChevronDown, ChevronRight, FileText, FolderOpen, History, Loader2, Mic, Plus, Settings2,
} from "lucide-react";
import { Link, useRouter } from "@/i18n/navigation";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { formatTrainingLabel } from "@/lib/training-labels";
import { CareerGoalForm, type CareerGoal } from "@/components/dashboard/command-center-hero";
import { CoachAdviceCard } from "@/components/dashboard/coach-advice-card";
import { ModelSetupNotice } from "@/components/dashboard/model-setup-notice";
import styles from "@/components/dashboard/workbench.module.css";
import { getAnalyses as getLocalAnalyses } from "@/lib/storage";
import { trackPageLeave, trackPageView } from "@/lib/tracker";
import { ensureLegacyPersonalDraftsMigrated, loadDesktopDrafts } from "@/lib/desktop-drafts-client";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { StoredAnalysis } from "@/lib/types";

interface Role {
  caseId: string;
  company: string;
  role: string;
}

interface CaseSummary extends Role {
  pendingTrainingTasks: number;
  completedTrainingTasks: number;
  pendingTasks: Array<{ id?: string; title: string; priority: string }>;
  nextRecommendedTask: { id?: string; title: string } | null;
  topWeaknesses: Array<{ weakness: string }>;
  nextRoundAdvice?: { reason: string; shouldContinueTraining: boolean } | null;
  companySource?: string;
}

interface RecentTraining {
  id: string;
  type: string;
  title: string;
  summary: string;
  status: string;
  createdAt: string;
}

interface WorkbenchProfile {
  preparationCases?: CaseSummary[];
  evidenceCases?: Role[];
  careerGoal?: CareerGoal | null;
  analyses?: StoredAnalysis[];
  recentTrainings?: RecentTraining[];
}

interface SkillPracticeSummary {
  status: "unverified" | "waiting_transfer" | "verified";
  nextTask: { id: string; title: string; questionText: string; questionKind: string } | null;
  nextReason?: string;
  nextReasonKey?: string;
  nextReasonValues?: Record<string, string | number>;
  transferComparison: { delta: number } | null;
  observations: Array<{ attemptId: string; evidence: string; score: number }>;
  evidenceBasis?: Array<{ attemptId: string; score: number; used: boolean; reason: string; reasonKey: string; reasonValues: Record<string, string | number>; questionKind: string; attemptKind: string | null }>;
  sourceObservation?: { attemptId: string; evidence: string; score: number } | null;
}

interface WorkbenchCase extends Role {
  summary?: CaseSummary;
  scoped: boolean;
}

type WorkbenchState =
  | { status: "loading" | "signIn" | "error" }
  | { status: "ready"; profile: WorkbenchProfile; refreshFailed?: boolean };

function readDraftStep() {
  // Desktop drafts are library-scoped; never fall back to an origin-local cache.
  if (getDesktopBridge()) return 0;
  try {
    const resume = localStorage.getItem("mianjingbao_resume_text")?.trim();
    if (!resume) return 0;

    const jd = localStorage.getItem("mianjingbao_jd_content")?.trim();
    if (!jd) return 1;
    try {
      const parsed = JSON.parse(jd) as { content?: unknown } | null;
      return typeof parsed?.content === "string" && parsed.content.trim() ? 2 : 1;
    } catch {
      return 2;
    }
  } catch {
    return 0;
  }
}

function readDraftStepFromDrafts(drafts: {
  resumeText?: string;
  jd?: { content?: string };
} | null): number {
  if (typeof drafts?.resumeText === "string") {
    if (!drafts.resumeText.trim()) return 0;
    return drafts.jd?.content?.trim() ? 2 : 1;
  }
  return readDraftStep();
}

function getWorkbenchCases(profile: WorkbenchProfile): WorkbenchCase[] {
  const summaries = profile.preparationCases ?? [];
  const roles = profile.evidenceCases ?? [];
  const byId = new Map(summaries.map((item) => [item.caseId, item]));
  const ownedIds = new Set(roles.map((item) => item.caseId));
  return [
    ...roles.map((role) => ({ ...role, summary: byId.get(role.caseId), scoped: true })),
    ...summaries.filter((item) => !ownedIds.has(item.caseId)).map((item) => ({
      caseId: item.caseId,
      role: item.role,
      company: item.company === "未归类" ? "" : item.company,
      summary: item,
      scoped: profile.evidenceCases === undefined && item.companySource === "preparation_case",
    })),
  ];
}

function pickNextCase(cases: WorkbenchCase[]) {
  const pending = cases.filter((item) => (item.summary?.pendingTrainingTasks ?? 0) > 0);
  if (pending.length > 0) {
    return pending.sort((a, b) => {
      const highA = a.summary?.pendingTasks.filter((task) => task.priority === "high").length ?? 0;
      const highB = b.summary?.pendingTasks.filter((task) => task.priority === "high").length ?? 0;
      return highB - highA || (b.summary?.pendingTrainingTasks ?? 0) - (a.summary?.pendingTrainingTasks ?? 0);
    })[0];
  }
  return cases.find((item) => item.scoped && item.summary?.nextRoundAdvice?.shouldContinueTraining) ?? cases[0];
}

function scopeQuery(item: WorkbenchCase, taskId?: string) {
  const query = new URLSearchParams();
  if (item.scoped) query.set("caseId", item.caseId);
  if (taskId) query.set("taskId", taskId);
  return query.size ? "?" + query : "";
}

export default function DashboardPage() {
  const t = useTranslations("dashboard");
  const tCommon = useTranslations("common");
  const tHeader = useTranslations("header");
  const tErrors = useTranslations("errors");
  const tTraining = useTranslations("trainingCenter");
  const locale = useLocale();
  const router = useRouter();
  const [state, setState] = useState<WorkbenchState>({ status: "loading" });
  const [reload, setReload] = useState(0);
  const [draftStep, setDraftStep] = useState(0);
  const [localAnalyses, setLocalAnalyses] = useState<StoredAnalysis[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [generatingId, setGeneratingId] = useState<string>();
  const [generationFailed, setGenerationFailed] = useState<string>();
  const [coachOpen, setCoachOpen] = useState(false);
  const [skillResult, setSkillResult] = useState<{ caseId: string; data: SkillPracticeSummary } | null>(null);

  useEffect(() => {
    trackPageView("dashboard");
    return () => trackPageLeave("dashboard");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || document.visibilityState === "hidden") return;
      loading = true;
      setDraftStep(readDraftStep());
      try {
        const [response, drafts] = await Promise.all([
          fetch("/api/growth-profile", {
            credentials: "include",
            cache: "no-store",
            signal: controller.signal,
          }),
          ensureLegacyPersonalDraftsMigrated().catch(() => {}).then(() => loadDesktopDrafts()),
        ]);
        if (controller.signal.aborted) return;
        setDraftStep(readDraftStepFromDrafts(drafts));
        if (response.status === 401 || response.status === 403) {
          setState({ status: "signIn" });
          return;
        }
        const json = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && json?.success && json.data) {
          const cachedAnalyses = getLocalAnalyses();
          setLocalAnalyses(Array.isArray(cachedAnalyses) ? cachedAnalyses : []);
          setState({ status: "ready", profile: json.data });
          return;
        }
      } catch {
        // An interrupted refresh keeps the last successful view.
      } finally {
        loading = false;
      }
      if (!controller.signal.aborted) {
        setState((previous) => previous.status === "ready"
          ? { ...previous, refreshFailed: true }
          : { status: "error" });
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [reload]);

  function retry() {
    if (state.status === "error") setState({ status: "loading" });
    setReload((value) => value + 1);
  }

  async function generateNextRound(item: WorkbenchCase) {
    if (generatingId) return;
    setGeneratingId(item.caseId);
    setGenerationFailed(undefined);
    try {
      const response = await fetch("/api/training-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "generate_next_round", caseId: item.caseId }),
      });
      const json = await response.json();
      if (response.ok && json?.success) {
        router.push("/training-center" + scopeQuery(item));
        return;
      }
      setGenerationFailed(item.caseId);
    } catch {
      setGenerationFailed(item.caseId);
    } finally {
      setGeneratingId(undefined);
    }
  }

  const profile = state.status === "ready" ? state.profile : null;
  const cases = profile ? getWorkbenchCases(profile) : [];
  const activeCase = cases.find((item) => item.caseId === selectedId) ?? pickNextCase(cases);
  const roleTitle = (item: Role) => item.role || item.company || tCommon("caseStatus.uncategorized");
  const nextTask = activeCase?.summary?.nextRecommendedTask ?? activeCase?.summary?.pendingTasks[0];
  const pendingCount = activeCase?.summary?.pendingTrainingTasks ?? 0;
  const nextRound = !pendingCount && activeCase?.scoped && activeCase.summary?.nextRoundAdvice?.shouldContinueTraining
    ? activeCase.summary.nextRoundAdvice
    : null;
  const canReview = (activeCase?.summary?.completedTrainingTasks ?? 0) > 0;
  const careerGoal = profile?.careerGoal ?? null;
  const activeCaseId = activeCase?.scoped ? activeCase.caseId : undefined;
  const skillPractice = skillResult?.caseId === activeCaseId ? skillResult?.data : null;

  useEffect(() => {
    let cancelled = false;
    if (!activeCaseId) return;
    fetch(`/api/training-skills?caseId=${encodeURIComponent(activeCaseId)}`, { credentials: "include", cache: "no-store" })
      .then((res) => res.json().catch(() => null))
      .then((json) => {
        if (!cancelled && json?.success && json?.data) setSkillResult({ caseId: activeCaseId, data: json.data as SkillPracticeSummary });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activeCaseId]);

  const skillTask = skillPractice?.nextTask ?? null;
  const skillObservation = skillPractice?.sourceObservation ?? skillPractice?.observations[0] ?? null;
  const serverAnalysisIds = new Set((profile?.analyses ?? []).map((item) => item.id));
  const localHistory = profile ? localAnalyses.filter((item) => !serverAnalysisIds.has(item.id)) : [];
  const activities = [
    ...(profile?.recentTrainings ?? []).map((item) => ({
      ...item,
      kind: item.type === "mock_interview" ? t("caseTypeMock") : item.type === "sprint" ? t("caseTypeSprint") : t("caseTypeDebrief"),
      href: item.status === "training_failed"
        ? "/training-center?retryTrainingHistoryId=" + encodeURIComponent(item.id)
        : item.type === "mock_interview" ? "/interview-review" : "/history",
      icon: item.type === "mock_interview" ? Mic : History,
    })),
    ...(profile?.analyses ?? []).slice(0, 4).map((item) => ({
      id: item.id,
      type: "analysis",
      title: t("flowStepAnalysis"),
      kind: "",
      summary: item.summary,
      status: "",
      createdAt: item.createdAt,
      href: "/history",
      icon: FileText,
    })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 4);
  const draftActions = [
    { href: "/resume", label: t("flowResume"), hint: t("flowHintEmpty") },
    { href: "/jd", label: t("flowJd"), hint: t("flowHintResume") },
    { href: "/analysis", label: t("flowAnalysis"), hint: t("flowHintJd") },
  ];
  const draftAction = draftActions[draftStep];

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className={`workspace-page ${styles.workspace}`}>
        <WorkspaceHeading title={t("workspaceTitle")} description={t("workspaceSubtitle")} actions={activeCase ? (
            <Link href="/resume" className={styles.secondaryButton} prefetch={false}>
              <Plus size={16} aria-hidden="true" />
              {t("workspaceNewRole")}
            </Link>
          ) : undefined} />

        <ModelSetupNotice />

        {state.status === "loading" && (
          <p className={styles.notice} role="status">
            <Loader2 size={17} className={styles.spinner} aria-hidden="true" />
            {t("loading")}
          </p>
        )}
        {state.status === "error" && (
          <div className={styles.notice} role="alert">
            <span>{t("workspaceLoadFailed")}</span>
            <button className={styles.secondaryButton} onClick={retry} type="button">{tErrors("retry")}</button>
          </div>
        )}
        {state.status === "ready" && state.refreshFailed && (
          <div className={styles.notice} role="alert">
            <span>{t("workspaceLoadFailed")}</span>
            <button className={styles.secondaryButton} onClick={retry} type="button">{tErrors("retry")}</button>
          </div>
        )}

        {activeCase ? (
          <div className={styles.workbenchGrid}>
            <section className={styles.currentCase} aria-labelledby="workbench-current-role">
              <p className={styles.context}>{t("goal")}</p>
              <h2 id="workbench-current-role">{roleTitle(activeCase)}</h2>
              {activeCase.role && activeCase.company && <p className={styles.company}>{activeCase.company}</p>}

              <section className={`workspace-section ${styles.focus}`} aria-labelledby="workbench-next-action">
                <div className={styles.focusContent}>
                  <p className={styles.context}>{skillTask ? t("skillNextStep") : t("nextStepLabel")}</p>
                  <h3 id="workbench-next-action">{skillTask?.title || nextTask?.title || (nextRound ? t("roundDoneSuggestion") : pendingCount ? t("todayTask") : t("caseTypeMock"))}</h3>
                  {skillTask ? (
                    <p className={styles.description}>{skillTask.questionText}</p>
                  ) : (!nextRound || nextRound.reason) && (
                    <p className={styles.description}>
                      {nextRound ? nextRound.reason : pendingCount ? t("pendingTasksLeft", { count: pendingCount }) : t("flowHintQuestions")}
                    </p>
                  )}
                  {skillPractice && <details className={styles.reason}>
                    <summary>{t("practiceReason")}<ChevronDown size={14} aria-hidden="true" /></summary>
                  {skillPractice?.nextReasonKey ? (
                    <p className={styles.description}>{t(`skillReason.${skillPractice.nextReasonKey}` as Parameters<typeof t>[0], skillPractice.nextReasonValues)}</p>
                  ) : skillPractice?.nextReason ? (
                    <p className={styles.description}>{skillPractice.nextReason}</p>
                  ) : null}
                  {skillPractice?.evidenceBasis?.filter((item) => item.used).slice(0, 2).map((item) => (
                    <p key={item.attemptId} className={styles.weakness}>
                      {t("skillEvidenceUsed", {
                        kind: item.attemptKind === "transfer" ? t("kindTransfer") : item.attemptKind === "revision" ? t("kindRevision") : t("kindOriginal"),
                        score: item.score,
                        reason: t(`skillBasis.${item.reasonKey}` as Parameters<typeof t>[0], item.reasonValues),
                      })}
                    </p>
                  ))}
                  {skillPractice?.status === "unverified" && (
                    <p className={styles.weakness}>{t("skillPendingVerification")}</p>
                  )}
                  {skillPractice?.transferComparison && skillPractice.transferComparison.delta >= 0 && (
                    <p className={styles.weakness}>
                      {t("skillTransferVerified", { delta: `${skillPractice.transferComparison.delta > 0 ? "+" : ""}${skillPractice.transferComparison.delta}` })}
                    </p>
                  )}
                  </details>}
                  {skillObservation && (
                    <Link
                      href={`/growth${scopeQuery(activeCase)}#training-observation-${encodeURIComponent(skillObservation.attemptId)}`}
                      className={styles.textLink}
                      prefetch={false}
                    >
                      {t("skillSourceLink")}
                    </Link>
                  )}
                  {!skillTask && pendingCount > 0 && activeCase.summary?.topWeaknesses[0]?.weakness && (
                    <p className={styles.weakness}>{t("topWeakness")} · {formatTrainingLabel(activeCase.summary.topWeaknesses[0].weakness, tCommon)}</p>
                  )}
                  {generationFailed === activeCase.caseId && (
                    <p className={styles.actionError} role="alert">{t("workspaceGenerateFailed")}</p>
                  )}
                </div>
                <div className={styles.actions}>
                    {skillTask ? (
                      <Link
                        className={styles.primaryButton}
                        href={"/training-center" + scopeQuery(activeCase, skillTask.id)}
                        prefetch={false}
                      >
                        {t("continueTraining")}
                        <ArrowRight size={16} aria-hidden="true" />
                      </Link>
                    ) : nextRound ? (
                      <button
                        type="button"
                        className={styles.primaryButton}
                        disabled={Boolean(generatingId)}
                        onClick={() => void generateNextRound(activeCase)}
                      >
                        {generatingId === activeCase.caseId ? t("generating") : t("generateNextRound")}
                        {generatingId === activeCase.caseId && <Loader2 size={16} className={styles.spinner} aria-hidden="true" />}
                      </button>
                    ) : (
                      <Link
                        className={styles.primaryButton}
                        href={(pendingCount ? "/training-center" : "/mock-interview") + scopeQuery(activeCase, pendingCount ? nextTask?.id : undefined)}
                        prefetch={false}
                      >
                        {pendingCount ? t("continueTraining") : t("flowMock")}
                        <ArrowRight size={16} aria-hidden="true" />
                      </Link>
                    )}
                    {canReview && (
                      <Link href={"/growth" + scopeQuery(activeCase)} className={styles.textLink} prefetch={false}>
                        {tHeader("growth")}
                      </Link>
                    )}
                </div>
              </section>
              <nav className={styles.roleActions} aria-label={t("preparationPath")}>
                {[
                  { href: "/analysis", icon: FileText, label: t("roleMaterials"), hint: t("roleMaterialsHint") },
                  { href: "/mock-interview", icon: Mic, label: t("caseTypeMock"), hint: t("interviewHint") },
                  { href: "/growth", icon: History, label: tHeader("growth"), hint: t("growthHint") },
                ].map(({ href, icon: Icon, label, hint }) => <Link key={href} href={href + scopeQuery(activeCase)} prefetch={false}><Icon size={16} aria-hidden="true" /><span><strong>{label}</strong><small>{hint}</small></span><ChevronRight size={14} aria-hidden="true" /></Link>)}
              </nav>
            </section>

            <section className={styles.roleSection} aria-labelledby="workbench-roles">
              <h2 id="workbench-roles">{t("workspaceRoles")}</h2>
              <ul className={styles.roleList}>
                {cases.map((item) => {
                  const selected = activeCase.caseId === item.caseId;
                  const pending = item.summary?.pendingTrainingTasks ?? 0;
                  return (
                    <li key={item.caseId}>
                      <button
                        type="button"
                        className={styles.roleRow}
                        aria-pressed={selected}
                        onClick={() => setSelectedId(item.caseId)}
                      >
                        <Briefcase size={17} aria-hidden="true" />
                        <span className={styles.rowBody}>
                          <span className={styles.rowTitle}>{roleTitle(item)}</span>
                          <span className={styles.rowMeta}>
                            {item.role && item.company ? item.company + " · " : ""}
                            {pending > 0 ? t("pendingTasksLeft", { count: pending }) : t("noPendingTraining")}
                          </span>
                        </span>
                        <ChevronRight size={16} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        ) : (profile || state.status === "signIn") ? (
          <section className={styles.start} aria-labelledby="workbench-get-started">
            <div className={styles.startContent}>
            <p className={styles.context}>{t("startKicker")}</p>
            <h2 id="workbench-get-started">{draftStep ? t("resumeFlow") : t("startTitle")}</h2>
            <p className={styles.startDescription}>{draftStep ? draftAction.hint : t("startDescription")}</p>
            <Link className={styles.primaryButton} href={draftAction.href} prefetch={false}>
              {draftAction.label}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
            {state.status === "signIn" && (
              <p className={styles.description}>{t("workspaceLoadFailed")}</p>
            )}
            </div>
            <div className={styles.startPath}>
              <h3>{t("preparationPath")}</h3>
              <ol className={styles.steps} aria-label={t("flowProgress")}>
                {[
                  { title: t("flowStepResume"), hint: t("stepResumeHint"), href: "/resume" },
                  { title: t("flowStepJd"), hint: t("stepJdHint"), href: "/jd" },
                  { title: t("flowStepAnalysis"), hint: t("stepAnalysisHint"), href: "/analysis" },
                ].map((step, index) => <li key={step.href} aria-current={index === draftStep ? "step" : undefined}><span className={styles.stepNumber}>{index + 1}</span><Link href={step.href} prefetch={false}><strong>{step.title}</strong><span>{step.hint}</span></Link></li>)}
              </ol>
            </div>
          </section>
        ) : null}

        {activities.length > 0 && (
          <section className={styles.activitySection} aria-labelledby="workbench-history">
            <div className={styles.sectionHeading}>
              <h2 id="workbench-history">{t("history")}</h2>
              <Link href="/history" className={styles.textLink} prefetch={false}>{t("viewHistory")}</Link>
            </div>
            <ul className={styles.activityList}>
              {activities.map((item) => (
                <li key={item.type + ":" + item.id}>
                  <Link href={item.href} className={styles.activityRow} prefetch={false}>
                    <item.icon size={17} aria-hidden="true" />
                    <span className={styles.rowBody}>
                      <span className={styles.rowTitle}>{item.title || item.kind}</span>
                      {item.summary && <span className={styles.rowMeta}>{item.summary}</span>}
                      {item.status === "training_failed" && (
                        <span className={styles.retryStatus}>
                          <AlertTriangle size={13} aria-hidden="true" />
                          {tCommon("trainingGenerationFailed")} · {tTraining("retryGenerate")}
                        </span>
                      )}
                    </span>
                    <time dateTime={item.createdAt}>
                      {new Date(item.createdAt).toLocaleDateString(locale, { month: "short", day: "numeric" })}
                    </time>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {profile && (activeCase || careerGoal || activities.length > 0 || localHistory.length > 0) && (
          <div className={styles.extras}>
            {localHistory.length > 0 && (
              <details className={styles.disclosure}>
                <summary>{t("workspaceLocalHistory")}<ChevronDown size={16} aria-hidden="true" /></summary>
                <ul className={styles.localHistory}>
                  {localHistory.map((item) => (
                    <li key={item.id}>
                      <p className={styles.rowTitle}>{item.summary || t("flowStepAnalysis")}</p>
                      <p className={styles.rowMeta}>
                        {new Date(item.createdAt).toLocaleDateString(locale)} · {t("scoreLabel")} {item.overallScore}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <details className={styles.disclosure}>
              <summary>{t("editGoal")}<ChevronDown size={16} aria-hidden="true" /></summary>
              <CareerGoalForm goal={careerGoal} onSaved={(goal) => {
                setState((previous) => previous.status === "ready"
                  ? { ...previous, profile: { ...previous.profile, careerGoal: goal } }
                  : previous);
                setReload((value) => value + 1);
              }} />
            </details>
            {careerGoal && (
              <details className={styles.disclosure} onToggle={(event) => setCoachOpen(event.currentTarget.open)}>
                <summary>{t("coachAdviceTitle")}<ChevronDown size={16} aria-hidden="true" /></summary>
                {coachOpen && <CoachAdviceCard />}
              </details>
            )}
          </div>
        )}
        {profile && <div className={styles.libraryBar}><Link href="/library" prefetch={false}><FolderOpen size={14} aria-hidden="true" />{t("libraryNote")}</Link><Link href="/settings" title={t("modelSettingsHint")} prefetch={false}><Settings2 size={14} aria-hidden="true" />{t("modelSettings")}</Link></div>}
      </main>
    </div>
  );
}
