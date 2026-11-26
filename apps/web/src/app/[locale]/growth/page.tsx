"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading, WorkspaceEmpty } from "@/components/layout/workspace-heading";
import { formatTrainingLabel } from "@/lib/training-labels";
import styles from "@/components/training/growth-record.module.css";
import { trackPageView, trackPageLeave } from "@/lib/tracker";
import { toast } from "sonner";
import { Link } from "@/i18n/navigation";
import { ArrowRight, FileText, RefreshCw } from "lucide-react";
import dynamic from "next/dynamic";

// 图表库只在用户打开“能力趋势”时加载，避免拖慢成长档案首屏。
const TrendChart = dynamic(() => import("./trend-chart").then((module) => ({ default: module.TrendChart })), {
  ssr: false,
  loading: () => <p className={styles.loadState} role="status" />,
});

const DIMENSION_KEYS = ["logic", "expression", "professionalism", "structure", "depth"] as const;
const DIMENSION_LABEL_KEYS: Record<string, string> = {
  logic: "dimension.logic",
  expression: "dimension.expression",
  professionalism: "dimension.professionalism",
  structure: "dimension.structure",
  depth: "dimension.depth",
};
const TREND_COLORS: Record<string, string> = {
  logic: "var(--chart-1)",
  expression: "var(--chart-2)",
  professionalism: "var(--chart-3)",
  structure: "var(--chart-4)",
  depth: "var(--chart-5)",
};

interface EvidenceItem {
  id: string;
  weakness: string;
  sourceType: string;
  sourceId: string;
  title: string;
  taskType: string;
  postScore: number | null;
  scoreSource: string;
  evidence: string;
  nextAction: string;
  completedAt: string;
}

interface TrainingObservation {
  attemptId: string;
  attemptKind: "initial" | "revision" | "transfer" | null;
  taskId: string;
  taskTitle: string | null;
  caseId: string;
  dimension: string;
  createdAt: string;
  score: number;
  questionText: string | null;
  answerExcerpt: string | null;
  evidence: string;
  nextAction?: string;
  scoreSource: string | null;
  rubricKey: string | null;
  rubricVersion: string | null;
  memoryStatus?: "active" | "excluded" | "paused";
  userNote?: string;
  userCorrectedAt?: string | null;
}

interface SkillTransferComparison {
  original: { attemptId: string; score: number; answerExcerpt: string | null; questionText: string | null; createdAt: string };
  transfer: { attemptId: string; score: number; answerExcerpt: string | null; questionText: string | null; createdAt: string };
  delta: number;
}

interface SourcedSkillPractice {
  status: "unverified" | "waiting_transfer" | "verified";
  transferComparison: SkillTransferComparison | null;
  observations: Array<{ attemptId: string; evidence: string; memoryStatus: string }>;
}

interface EvidenceComparison {
  kind?: "revision" | "transfer";
  dimension: string;
  caseId: string;
  taskId: string;
  taskTitle: string | null;
  questionText: string | null;
  previous: { attemptId: string; score: number; createdAt: string };
  latest: { attemptId: string; score: number; createdAt: string };
  delta: number;
}

interface GrowthData {
  completedTrainingCount: number;
  pendingTrainingCount: number;
  skippedTrainingCount: number;
  highFrequencyWeaknesses: Array<{ weakness: string; count: number }>;
  trainingEvidenceChain: EvidenceItem[];
  skillProfileTrend: Record<string, Array<{ date: string; score: number }>>;
  skillProfileCurrent: Record<string, { score: number; level: string; evidenceCount: number }>;
  streakDays: number;
  trainingObservations?: TrainingObservation[];
  evidenceComparisons?: EvidenceComparison[];
  skillPractice?: SourcedSkillPractice | null;
  evidenceCases?: Array<{ caseId: string; company: string; role: string }>;
}

const SOURCE_TYPE_LABEL_KEYS: Record<string, string> = {
  skill_practice: "sourceType.skill_practice",
  analysis: "sourceType.analysis",
  mock_interview: "sourceType.mock_interview",
  sprint: "sourceType.sprint",
  failure_debrief: "sourceType.interview_outcome",
  outcome: "sourceType.interview_outcome",
  role_task: "sourceType.role_task",
};

const TASK_TYPE_LABEL_KEYS: Record<string, string> = {
  technical_explain: "taskType.technical_explain",
  motivation_answer: "taskType.motivation_answer",
  pressure_mock: "taskType.pressure_mock",
  star_rewrite: "taskType.star_rewrite",
  risk_fix: "taskType.risk_fix",
  project_deep_dive: "taskType.project_deep_dive",
};

const SCORE_SOURCE_LABEL_KEYS: Record<string, string> = {
  ai_scored: "scoreSource.ai",
  self_reported: "scoreSource.self",
  manual: "scoreSource.manual",
};

function formatDate(iso: string, locale: string) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function observationAnchor(attemptId: string) {
  return `training-observation-${attemptId}`;
}

export default function GrowthPage() {
  const caseId = useSearchParams().get("caseId")?.trim();
  useEffect(() => {
    trackPageView("growth");
    return () => trackPageLeave("growth");
  }, []);

  return <GrowthView key={caseId === undefined ? "all" : `case:${caseId}`} caseId={caseId} />;
}

function GrowthView({ caseId }: { caseId?: string }) {
  const t = useTranslations("growth");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const caseScoped = caseId !== undefined;
  const caseQuery = caseScoped ? `?caseId=${encodeURIComponent(caseId)}` : "";
  const [data, setData] = useState<GrowthData | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [memoryNote, setMemoryNote] = useState("");
  const [memoryBusy, setMemoryBusy] = useState<string | null>(null);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [tab, setTab] = useState<"records" | "compare" | "trend">("records");
  const lastAnchor = useRef<string | null>(null);
  const labels = useMemo(() => {
    const resolve = (map: Record<string, string>, key: string) =>
      tCommon((map[key] ?? "caseStatus.uncategorized") as Parameters<typeof tCommon>[0]);
    return {
      sourceType: (k: string) => resolve(SOURCE_TYPE_LABEL_KEYS, k),
      taskType: (k: string) => resolve(TASK_TYPE_LABEL_KEYS, k),
      scoreSource: (k: string) => resolve(SCORE_SOURCE_LABEL_KEYS, k),
      dimension: (k: string) => resolve(DIMENSION_LABEL_KEYS, k),
    };
  }, [tCommon]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/growth-profile${caseQuery}`, { credentials: "include", cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const json = await response.json();
        if (!cancelled && json?.success && json.data) setData(json.data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [caseQuery, reload]);

  useEffect(() => {
    if (!data) return;
    let frame = 0;
    let focusFrame = 0;
    const locateAnswer = () => {
      const hash = window.location.hash;
      if (!hash || hash === lastAnchor.current) return;
      let id: string;
      try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
      if (!id.startsWith("training-observation-") || !document.getElementById(id)) return;
      lastAnchor.current = hash;
      frame = requestAnimationFrame(() => {
        setTab("records");
        focusFrame = requestAnimationFrame(() => {
          const answer = document.getElementById(id);
          answer?.scrollIntoView({ block: "start" });
          answer?.focus({ preventScroll: true });
        });
      });
    };
    locateAnswer();
    window.addEventListener("hashchange", locateAnswer);
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(focusFrame); window.removeEventListener("hashchange", locateAnswer); };
  }, [data]);

  const patchMemory = async (
    attemptId: string,
    action: "correct" | "exclude" | "pause" | "restore" | "delete",
    patch: { evidence?: string; userNote?: string } = {},
  ) => {
    setMemoryBusy(attemptId);
    try {
      const res = await fetch("/api/training-evidence", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: attemptId, action, ...patch }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.error || t("memoryFailed"));
        return;
      }
      if (action === "delete") toast.success(t("memoryDeleted"));
      else if (action === "correct") toast.success(t("memoryCorrected"));
      setEditingMemoryId(null);
      setReload((value) => value + 1);
    } catch {
      toast.error(t("memoryFailed"));
    } finally {
      setMemoryBusy(null);
    }
  };

  const pageHeading = <WorkspaceHeading title={t("title")} description={t("subtitle")} actions={<Link className="workspace-text-link" href={`/training-center${caseQuery}`}>{t("goTrainingCenter")}</Link>} />;
  if (loading || !data) {
    return <div className="min-h-screen flex flex-col"><Header /><main className="workspace-page">{pageHeading}
      <div className={styles.loadState} role={loading ? "status" : "alert"}>
        <p>{loading ? t("loading") : t("loadFailed")}</p>
        {!loading && <Button variant="outline" onClick={() => setReload((value) => value + 1)}><RefreshCw size={14} />{tErrors("retry")}</Button>}
        {!loading && caseScoped && <Link href="/growth" className="workspace-text-link">{t("caseFilterAll")}</Link>}
      </div>
    </main></div>;
  }

  const observations = data.trainingObservations ?? [];
  const comparisons = data.evidenceComparisons ?? [];
  const observedTaskIds = new Set(observations.map((item) => item.taskId));
  const visibleAttemptIds = new Set(observations.map((item) => item.attemptId));
  const legacyChain = (data.trainingEvidenceChain ?? []).filter((item) => !observedTaskIds.has(item.id));
  const hasEvidence = observations.length > 0 || legacyChain.length > 0;
  const evidenceCases = data.evidenceCases ?? [];
  const caseLabels = new Map(evidenceCases.map((item) => [item.caseId, [item.company, item.role].filter(Boolean).join(" · ") || t("caseUnattributed")]));
  const caseLabel = (id: string) => id ? caseLabels.get(id) ?? t("caseUnavailable") : t("caseUnattributed");
  const weaknessLabel = (value: string) => formatTrainingLabel(value, tCommon);
  const attemptLabel = (kind: TrainingObservation["attemptKind"]) => t(kind === "revision" ? "attemptRevision" : kind === "transfer" ? "attemptTransfer" : "attemptInitial");
  const memoryStatus = (status?: string) => status === "excluded" ? t("memoryStatusExcluded") : status === "paused" ? t("memoryStatusPaused") : "";
  const deltaText = (delta: number) => delta === 0 ? t("deltaFlat") : `${delta > 0 ? "+" : ""}${delta} ${t("deltaUnit")}`;
  const transfer = data.skillPractice?.transferComparison;
  const trend = data.skillProfileTrend ?? {};
  const current = data.skillProfileCurrent ?? {};
  const trendDates = new Set<string>();
  for (const dim of DIMENSION_KEYS) for (const point of trend[dim] ?? []) trendDates.add(point.date);
  const chartData = [...trendDates].sort().map((date) => {
    const row: Record<string, string | number> = { date };
    for (const dim of DIMENSION_KEYS) {
      const point = (trend[dim] ?? []).find((item) => item.date === date);
      if (point) row[dim] = point.score;
    }
    return row;
  });
  const showObservation = (attemptId: string) => {
    setTab("records");
    const id = observationAnchor(attemptId);
    const hash = `#${encodeURIComponent(id)}`;
    lastAnchor.current = hash;
    window.history.replaceState(null, "", hash);
    requestAnimationFrame(() => {
      const answer = document.getElementById(id);
      answer?.scrollIntoView({ block: "start" });
      answer?.focus({ preventScroll: true });
    });
  };
  const trainingLink = <Link href={`/training-center${caseQuery}`} className="workspace-primary-link">{t("goTrainingCenter")}<ArrowRight size={14} /></Link>;

  const renderMemoryControls = (item: TrainingObservation) => <div className={styles.memory}>
    <div className={styles.memoryLabel}><span>{t("memoryTitle")}</span>{memoryStatus(item.memoryStatus) && <span>{memoryStatus(item.memoryStatus)}</span>}</div>
    {item.userNote && <p className={styles.note}>{t("memoryNote")}: {item.userNote}</p>}
    {editingMemoryId === item.attemptId ? <div className={styles.memoryEditor}>
      <label>{t("observation")}<textarea aria-label={t("observation")} value={memoryDraft} onChange={(event) => setMemoryDraft(event.target.value)} /></label>
      <label>{t("memoryNote")}<input aria-label={t("memoryNote")} value={memoryNote} onChange={(event) => setMemoryNote(event.target.value)} /></label>
      <div className={styles.memoryActions}><Button size="sm" disabled={memoryBusy === item.attemptId} onClick={() => void patchMemory(item.attemptId, "correct", { evidence: memoryDraft, userNote: memoryNote })}>{t("memorySave")}</Button><Button size="sm" variant="ghost" onClick={() => setEditingMemoryId(null)}>{t("memoryCancel")}</Button></div>
    </div> : <div className={styles.memoryActions}>
      <Button size="sm" variant="ghost" disabled={memoryBusy === item.attemptId} onClick={() => { setEditingMemoryId(item.attemptId); setMemoryDraft(item.evidence); setMemoryNote(item.userNote ?? ""); }}>{t("memoryCorrect")}</Button>
      {(item.memoryStatus ?? "active") === "active" ? <>
        <Button size="sm" variant="ghost" disabled={memoryBusy === item.attemptId} onClick={() => void patchMemory(item.attemptId, "pause")}>{t("memoryPause")}</Button>
        <Button size="sm" variant="ghost" disabled={memoryBusy === item.attemptId} onClick={() => void patchMemory(item.attemptId, "exclude")}>{t("memoryExclude")}</Button>
      </> : <Button size="sm" variant="ghost" disabled={memoryBusy === item.attemptId} onClick={() => void patchMemory(item.attemptId, "restore")}>{t("memoryRestore")}</Button>}
      <Button size="sm" variant="ghost" className="text-destructive" disabled={memoryBusy === item.attemptId} onClick={() => { if (deletingMemoryId === item.attemptId) { setDeletingMemoryId(null); void patchMemory(item.attemptId, "delete"); } else setDeletingMemoryId(item.attemptId); }}>{deletingMemoryId === item.attemptId ? t("memoryDeleteConfirm") : t("memoryDelete")}</Button>
      {deletingMemoryId === item.attemptId && <Button size="sm" variant="ghost" onClick={() => setDeletingMemoryId(null)}>{t("memoryCancel")}</Button>}
    </div>}
  </div>;

  return <div className="min-h-screen flex flex-col"><Header /><main className={`workspace-page ${styles.page}`}>
    {pageHeading}
    {evidenceCases.length > 0 && <nav className={styles.filters} aria-label={t("caseFilterLabel")}>
      <Link href="/growth" aria-current={caseId === undefined ? "page" : undefined}>{t("caseFilterAll")}</Link>
      {evidenceCases.map((item) => <Link key={item.caseId} href={`/growth?caseId=${encodeURIComponent(item.caseId)}`} aria-current={caseId === item.caseId ? "page" : undefined}>{caseLabel(item.caseId)}</Link>)}
    </nav>}
    <div className="workspace-tabs" aria-label={t("viewLabel")}>
      {(["records", "compare", "trend"] as const).map((value) => <button type="button" key={value} aria-pressed={tab === value} aria-controls={`growth-${value}`} onClick={() => setTab(value)}>{t(`view${value === "records" ? "Records" : value === "compare" ? "Compare" : "Trend"}`)}</button>)}
    </div>
    <section id="growth-records" hidden={tab !== "records"}>
      {!hasEvidence ? <div className={styles.firstRecord}>
        <WorkspaceEmpty title={t("emptyRecordsTitle")} description={t("emptyRecordsDescription")} action={trainingLink} />
        <ol className={styles.recordSteps}>{[t("recordStepAnswer"), t("recordStepPractice"), t("recordStepCompare")].map((label, index) => <li key={label}><span>{index + 1}</span>{label}</li>)}</ol>
      </div> : <div className={styles.recordLayout}>
        <div>
          <div className={styles.sectionHeading}><h2>{t("latestAnswersTitle")}</h2><span>{t("recordCount", { count: observations.length + legacyChain.length })}</span></div>
          {observations.map((item) => <article key={item.attemptId} id={observationAnchor(item.attemptId)} tabIndex={-1} className={styles.record}>
            <header className={styles.recordHeading}><div><p className={styles.recordDate}>{formatDate(item.createdAt, locale)}<span>{attemptLabel(item.attemptKind)}</span></p><h3>{item.taskTitle ?? t("sourceUnavailable")}</h3><p className={styles.context}>{caseLabel(item.caseId)}<span>{weaknessLabel(item.dimension)}</span></p></div><p className={styles.score}><strong>{item.score}</strong><span>/ 100</span></p></header>
            <dl className={styles.answerContent}>
              <div><dt>{t("question")}</dt><dd>{item.questionText || t("questionMissing")}</dd></div>
              <div className={styles.answer}><dt>{t("answerExcerpt")}</dt><dd>{item.answerExcerpt || t("answerExcerptMissing")}</dd></div>
              <div><dt>{item.scoreSource === "ai_scored" ? t("observation") : t("evidenceLabel")}</dt><dd>{item.evidence || t("observationMissing")}</dd></div>
              {item.nextAction && <div><dt>{t("nextStep")}</dt><dd>{item.nextAction}</dd></div>}
            </dl>
            <p className={styles.provenance}>{item.scoreSource ? labels.scoreSource(item.scoreSource) : t("scoreSourceUnknown")}<span>{item.rubricKey ? weaknessLabel(item.rubricKey) : t("rubricUnknown")}{item.rubricVersion ? ` · ${t("rubricVersionValue", { version: item.rubricVersion })}` : ""}</span></p>
            {item.dimension === "personal_contribution" && renderMemoryControls(item)}
          </article>)}
          {legacyChain.length > 0 && <section><h2 className={styles.legacyTitle}>{t("historicalTasksTitle")}</h2>{legacyChain.map((item) => <article key={item.id} className={styles.record}>
            <header className={styles.recordHeading}><div><p className={styles.recordDate}>{formatDate(item.completedAt, locale)}</p><h3>{item.title}</h3><p className={styles.context}>{labels.sourceType(item.sourceType)}<span>{labels.taskType(item.taskType)}</span></p></div><p className={styles.score}><strong>{item.postScore ?? "—"}</strong><span>/ 100</span></p></header>
            <dl className={styles.answerContent}><div><dt>{t("weakness")}</dt><dd>{weaknessLabel(item.weakness)}</dd></div>{item.evidence && <div><dt>{t("evidenceLabel")}</dt><dd>{item.evidence}</dd></div>}{item.nextAction && <div><dt>{t("nextStep")}</dt><dd>{item.nextAction}</dd></div>}</dl><p className={styles.provenance}>{labels.scoreSource(item.scoreSource)}<span>{t("historicalEvidenceNote")}</span></p>
          </article>)}</section>}
        </div>
        <aside className={styles.aside}>
          <h2>{t("recordOverview")}</h2><dl className={styles.overview}><div><dt>{t("trainingCount")}</dt><dd>{data.completedTrainingCount}</dd></div><div><dt>{t("recordLabel")}</dt><dd>{observations.length + legacyChain.length}</dd></div>{!caseScoped && <div><dt>{t("streakLabel")}</dt><dd>{data.streakDays ?? 0}</dd></div>}</dl>
          {data.highFrequencyWeaknesses.length > 0 && <section><h2>{t("practiceFocus")}</h2><ul className={styles.weaknessList}>{data.highFrequencyWeaknesses.map((item) => <li key={item.weakness}><span>{weaknessLabel(item.weakness)}</span><span>{t("focusTaskCount", { count: item.count })}</span></li>)}</ul></section>}
          <p className={styles.note}>{t("recordsPrivacyHint")}</p><Link className="workspace-text-link" href="/history"><FileText size={14} />{t("openSummaries")}</Link>
        </aside>
      </div>}
    </section>
    <section id="growth-compare" hidden={tab !== "compare"}>
      {!transfer && comparisons.length === 0 ? <WorkspaceEmpty title={t("emptyCompareTitle")} description={t("comparisonEmptyHint")} action={trainingLink} /> : <>
        {transfer && <section className={styles.comparison}>
          <div className={styles.sectionHeading}><h2>{t("transferComparisonTitle")}</h2><span>{deltaText(transfer.delta)}</span></div><p className={styles.note}>{transfer.delta > 0 ? t("transferVerified") : transfer.delta === 0 ? t("transferUnchanged") : t("transferDropped")}</p>
          <div className={styles.comparisonPair}>{[{ label: t("transferOriginal"), item: transfer.original }, { label: t("transferTransfer"), item: transfer.transfer }].map(({ label, item }) => <div key={label} className={styles.comparisonAnswer}><div className={styles.comparisonScore}><h3>{label}</h3><strong>{item.score}</strong></div><p className={styles.note}>{item.questionText || t("questionMissing")}</p><p className={styles.comparisonExcerpt}>{item.answerExcerpt || t("answerExcerptMissing")}</p>{visibleAttemptIds.has(item.attemptId) && <button className="workspace-text-link" type="button" onClick={() => showObservation(item.attemptId)}>{t("viewAnswerEvidence")}</button>}</div>)}</div>
        </section>}
        {comparisons.length > 0 && <section className={styles.comparison}><h2>{t("comparisonTitle")}</h2><p className={styles.note}>{t("comparisonHint")}</p>{comparisons.map((item) => <article className={styles.comparisonRow} key={`${item.dimension}:${item.latest.attemptId}`}><div className={styles.sectionHeading}><h3>{item.taskTitle ?? t("sourceUnavailable")}</h3><span>{deltaText(item.delta)}</span></div><p className={styles.context}>{caseLabel(item.caseId)}<span>{weaknessLabel(item.dimension)}</span></p>{item.questionText && <p className={styles.note}>{item.questionText}</p>}<div className={styles.scorePair}>{[{ label: t("comparisonPrevious"), answer: item.previous }, { label: t("comparisonLatest"), answer: item.latest }].map(({ label, answer }) => <div key={label}><span>{label}</span><strong>{answer.score}</strong><time>{formatDate(answer.createdAt, locale)}</time>{visibleAttemptIds.has(answer.attemptId) && <button className="workspace-text-link" onClick={() => showObservation(answer.attemptId)}>{t("viewAnswerEvidence")}</button>}</div>)}</div></article>)}</section>}
      </>}
    </section>
    <section id="growth-trend" hidden={tab !== "trend"}>
      {!caseScoped && chartData.length > 0 ? <section className={styles.trend}><h2>{t("skillCurveTitle")}</h2><p className={styles.note}>{t("skillCurveHint")}</p>
        {tab === "trend" && <div className={styles.chart}><TrendChart data={chartData} series={DIMENSION_KEYS.filter((dim) => (trend[dim] ?? []).length > 0).map((dim) => ({ key: dim, name: labels.dimension(dim), color: TREND_COLORS[dim] }))} /></div>}
        <div className={styles.legend}>{DIMENSION_KEYS.filter((dim) => current[dim]).map((dim) => <span key={dim}><i style={{ background: TREND_COLORS[dim] }} />{labels.dimension(dim)}<strong>{current[dim].score}</strong></span>)}</div>
      </section> : <WorkspaceEmpty title={t("emptyTrendTitle")} description={caseScoped ? t("scopedTrendHint") : t("emptyTrendDescription")} action={caseScoped ? <Link href="/growth" className="workspace-primary-link">{t("caseFilterAll")}</Link> : trainingLink} />}
    </section>
  </main></div>;
}
