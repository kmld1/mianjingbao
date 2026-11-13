"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/i18n/navigation";
import { Clock, Trash2, RotateCcw, TrendingUp, TrendingDown, Minus, Target, CheckCircle2, ArrowRight, Dumbbell, BarChart3, Flame, AlertTriangle } from "lucide-react";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { SectionHeader } from "@/components/ui/glass-card";
import { ReportLibrary } from "@/components/history/report-library";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useTranslations, useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { trackPageView, trackPageLeave, track } from "@/lib/tracker";
import { compareAnalyses, computeUserProfile } from "@/lib/user-profile";
import type { AnalysisComparison } from "@/lib/user-profile";
import type { DrillResult, DrillTask, ScoreDimensions, StoredAnalysis } from "@/lib/types";
import { deleteAnalysis as deleteLocalAnalysis } from "@/lib/storage";
import { loadAnalysisDrills, migrateLegacyAnalysisDrillsFor } from "@/lib/analysis-drills-client";
import { applyDrillCompletion } from "@/lib/drill-completion";
import { getStreakDays as getLocalStreakDays, getTaskProgress as getLocalTaskProgress } from "@/lib/retention";
import { getCachedSegment, getSegmentGuidance } from "@/lib/user-segment";
import styles from "./history.module.css";

interface HistoryRecord {
  id: string;
  createdAt: string;
  type: string;
  title: string;
  summary: string;
  score: number;
  analysis: {
    id: string;
    overallScore: number;
    logic: number;
    expression: number;
    professionalism: number;
    structure: number;
    depth: number;
    summary: string;
    strengths: string;
    weaknesses: string;
    suggestions: string;
    perQuestion: string;
    nextBestAction: string;
    drillPlan: string;
    mockInterviewTopics: string;
    roleFitScore: number;
    bestFitRoles: string;
    gapAnalysis: string;
    actionPlan: string;
    resumeHighlights: string;
    resumeWeaknesses: string;
    jdMatchScore: number;
    jdFitPoints: string;
    riskPoints: string;
  } | null;
}

const DIMENSION_KEYS: (keyof ScoreDimensions)[] = ["logic", "expression", "professionalism", "structure", "depth"];

type SortMode = "time" | "score";

function mergeHistoryRecords(previous: HistoryRecord[], incoming: HistoryRecord[]) {
  const seen = new Set(previous.map((record) => record.id));
  return [...previous, ...incoming.filter((record) => !seen.has(record.id))]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

const parseJSON = <T,>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const toStoredAnalysis = (r: HistoryRecord): StoredAnalysis | null => {
  if (!r.analysis) return null;
  const a = r.analysis;
  return {
    id: a.id,
    createdAt: r.createdAt,
    jobType: r.type,
    overallScore: a.overallScore,
    dimensions: {
      logic: a.logic,
      expression: a.expression,
      professionalism: a.professionalism,
      structure: a.structure,
      depth: a.depth,
    },
    summary: a.summary,
    strengths: parseJSON<string[]>(a.strengths, []),
    weaknesses: parseJSON<string[]>(a.weaknesses, []),
    transcript: "",
    drillPlan: a.drillPlan ? parseJSON<DrillTask[]>(a.drillPlan, []) : undefined,
    nextBestAction: a.nextBestAction || undefined,
  };
};

export default function HistoryPage() {
  const t = useTranslations("history");
  const tDimensions = useTranslations("dimensions");
  const tAnalysis = useTranslations("analysis");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const reportParam = searchParams.get("report") || undefined;
  const recordParam = searchParams.get("record") || undefined;
  const [tab, setTab] = useState<"documents" | "records">(recordParam ? "records" : "documents");
  const [sortMode, setSortMode] = useState<SortMode>("time");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const recordsLoaded = useRef(false);
  const summaryLoaded = useRef(false);
  const [drillResultsByAnalysis, setDrillResultsByAnalysis] = useState<Record<string, DrillResult[]>>({});

  useEffect(() => {
    trackPageView("history");
    return () => trackPageLeave("history");
  }, []);

  useEffect(() => {
    if (tab !== "records" || recordsLoaded.current) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch("/api/history", { signal: controller.signal });
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error("fetch_failed");
        if (!controller.signal.aborted) {
          const records = json.data?.records || json.data || [];
          setRecords(Array.isArray(records) ? records : []);
          setNextCursor((json.data?.nextCursor as string | null | undefined) ?? null);
          setError("");
          recordsLoaded.current = true;
        }
      } catch {
        if (!controller.signal.aborted) {
          toast.error(t("loadFailed"));
          setError(t("loadFailed"));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [t, tab]);

  const loadMoreRecords = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetch(`/api/history?limit=50&cursor=${encodeURIComponent(nextCursor)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error("fetch_failed");
      const page = (json.data?.records ?? []) as HistoryRecord[];
      setRecords((previous) => mergeHistoryRecords(previous, page));
      setNextCursor((json.data?.nextCursor as string | null | undefined) ?? null);
    } catch {
      toast.error(t("loadFailed"));
    } finally {
      setLoadingMore(false);
    }
  };

  const linkedRecordLoaded = records.some((record) => record.id === recordParam);
  useEffect(() => {
    if (!recordParam || loading || tab !== "records" || linkedRecordLoaded) return;
    const controller = new AbortController();
    void fetch(`/api/history?id=${encodeURIComponent(recordParam)}`, { signal: controller.signal })
      .then(async (response) => {
        const json = await response.json();
        if (!response.ok || !json?.success) throw new Error("fetch_failed");
        const linked = (json.data?.records ?? []) as HistoryRecord[];
        if (!controller.signal.aborted) {
          setRecords((previous) => mergeHistoryRecords(previous, linked.filter((record) => record.id === recordParam)));
        }
      })
      .catch(() => { if (!controller.signal.aborted) toast.error(t("loadFailed")); });
    return () => controller.abort();
  }, [linkedRecordLoaded, loading, recordParam, t, tab]);

  useEffect(() => {
    if (!recordParam) return;
    let cancelled = false;
    let timer: number | undefined;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setTab("records");
      if (!records.some((record) => record.id === recordParam)) return;
      setExpandedId(recordParam);
      timer = window.setTimeout(() => {
        window.document.getElementById(`record-${recordParam}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
      }, 80);
    });
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [recordParam, records]);

  const sorted = sortMode === "score"
    ? [...records].sort((a, b) => b.score - a.score)
    : records;

  // 历史记录只解析一次；展开某条或切换排序时不重复 JSON.parse 全部记录。
  const recordViews = useMemo(() => {
    const views = new Map<string, {
      strengths: string[];
      weaknesses: string[];
      drillTasks: DrillTask[];
      comparison: AnalysisComparison | null;
    }>();
    records.forEach((record, index) => {
      const analysis = record.analysis;
      const previous = records[index + 1];
      const current = analysis ? toStoredAnalysis(record) : null;
      const previousAnalysis = previous?.analysis ? toStoredAnalysis(previous) : null;
      views.set(record.id, {
        strengths: analysis ? parseJSON<string[]>(analysis.strengths, []) : [],
        weaknesses: analysis ? parseJSON<string[]>(analysis.weaknesses, []) : [],
        drillTasks: analysis?.drillPlan ? parseJSON<DrillTask[]>(analysis.drillPlan, []) : [],
        comparison: current && previousAnalysis ? compareAnalyses(current, previousAnalysis) : null,
      });
    });
    return views;
  }, [records]);

  useEffect(() => {
    if (tab !== "records" || !expandedId) return;
    const record = records.find((item) => item.id === expandedId);
    const analysisId = record?.analysis?.id;
    const drills = recordViews.get(expandedId)?.drillTasks ?? [];
    if (!analysisId || drills.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        await migrateLegacyAnalysisDrillsFor(analysisId, drills);
      } catch {
        // A failed migration leaves the cache in place for the retry/archive guard.
      }
      try {
        const results = await loadAnalysisDrills(analysisId);
        if (!cancelled) {
          setDrillResultsByAnalysis((previous) => ({ ...previous, [analysisId]: results }));
        }
      } catch {
        // History keeps the last loaded completion state if the library cannot be read.
      }
    })();
    return () => { cancelled = true; };
  }, [expandedId, recordViews, records, tab]);

  const handleDelete = async ({ id, analysis }: HistoryRecord) => {
    if (deleting) return;
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }

    setDeleting(true);
    try {
      const res = await fetch(`/api/history?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error("delete_failed");

      if (analysis) {
        try { deleteLocalAnalysis(analysis.id); } catch {}
      }
      setRecords((prev) => prev.filter((r) => r.id !== id));
      setConfirmDeleteId(null);
      toast.success(t("deleted"));
    } catch {
      toast.error(t("deleteFailed"));
    } finally {
      setDeleting(false);
    }
  };

  const handleReAnalyze = () => {
    router.push("/analysis");
  };

  const getDrillCompletion = (analysisId: string, tasks: DrillTask[]) =>
    applyDrillCompletion(tasks, drillResultsByAnalysis[analysisId] ?? []);

  const streakDays = useMemo(() => getLocalStreakDays(), []);
  const taskProgress = useMemo(() => getLocalTaskProgress(), []);

  const [growthSummary, setGrowthSummary] = useState<{
    totalReviews: number;
    avgScore: number;
    recentProgress: number;
    weakDimensions: string[];
    frequentWeak: string[];
    scoreTrend: number;
  } | null>(null);

  useEffect(() => {
    if (tab !== "records" || summaryLoaded.current) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch("/api/growth-profile", { credentials: "include", cache: "no-store", signal: controller.signal });
        const json = await res.json();
        if (res.ok && json.success && json?.data && !controller.signal.aborted) {
          summaryLoaded.current = true;
          const d = json.data;
          const analyses = d.analyses || [];
          if (analyses.length >= 2) {
            const profile = computeUserProfile(analyses);
            const dimFreq: Record<string, number> = {};
            for (const a of analyses) {
              const dims = a.dimensions as unknown as Record<string, number>;
              for (const [k, v] of Object.entries(dims)) {
                if (v < 70) dimFreq[k] = (dimFreq[k] || 0) + 1;
              }
            }
            const frequentWeak = Object.entries(dimFreq)
              .sort(([, a], [, b]) => b - a)
              .slice(0, 2)
              .map(([k]) => k);
            setGrowthSummary({
              totalReviews: d.dbCounts?.analyses ?? analyses.length,
              avgScore: d.avgScore ?? profile.avgScore,
              recentProgress: d.recentProgress ?? profile.recentProgress,
              weakDimensions: d.weakDimensions || profile.weakDimensions,
              frequentWeak,
              scoreTrend: d.scoreTrend ?? profile.scoreTrend,
            });
          }
        }
      } catch {}
    })();
    return () => controller.abort();
  }, [tab]);

  // Hydration 安全：SSR/首次 render 用默认段位 guidance，挂载后读取本地段位
  const [guidance, setGuidance] = useState(() => getSegmentGuidance("new"));

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) setGuidance(getSegmentGuidance(getCachedSegment()));
    });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="flex flex-col min-h-screen bg-background">
      <Header />

      <main className={`workspace-page ${styles.page} workspace-document`}>
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />

        <div className="workspace-tabs"><button type="button" aria-pressed={tab === "documents"} onClick={() => setTab("documents")}>{t("documents")}</button><button type="button" aria-pressed={tab === "records"} onClick={() => setTab("records")}>{t("legacyRecords")}</button></div>
        <div hidden={tab !== "documents"}><ReportLibrary initialReportId={reportParam} /></div>
        <div hidden={tab !== "records"}>
        {growthSummary && (
          <div className="workspace-section">
            <div className="flex items-center gap-2 mb-4">
              <BarChart3 className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold">{t("growthReviewTitle")}</h3>
              {streakDays > 0 && (
                <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                  <Flame className="w-3 h-3" />{streakDays}天连续
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border pt-3 pb-4 md:grid-cols-4">
              <div className="min-w-0 py-1">
                <p className="text-xs text-muted-foreground">{t("totalReviewsLabel")}</p>
                <p className="text-lg font-bold">{growthSummary.totalReviews}</p>
              </div>
              <div className="min-w-0 py-1">
                <p className="text-xs text-muted-foreground">{t("avgScoreLabel")}</p>
                <p className="text-lg font-bold">{growthSummary.avgScore}</p>
              </div>
              <div className="min-w-0 py-1">
                <p className="text-xs text-muted-foreground">{t("recentProgressLabel")}</p>
                <p className={`text-lg font-bold inline-flex items-center gap-1 ${growthSummary.recentProgress > 0 ? "text-emerald-500" : growthSummary.recentProgress < 0 ? "text-red-400" : ""}`}>
                  {growthSummary.recentProgress > 0 ? <TrendingUp className="w-4 h-4" /> : growthSummary.recentProgress < 0 ? <TrendingDown className="w-4 h-4" /> : null}
                  {growthSummary.recentProgress > 0 ? `+${growthSummary.recentProgress}` : growthSummary.recentProgress}
                </p>
              </div>
              <div className="min-w-0 py-1">
                <p className="text-xs text-muted-foreground">{t("todayProgressLabel")}</p>
                <p className="text-lg font-bold">{taskProgress.tasksCompleted}/{taskProgress.tasksTotal}</p>
              </div>
            </div>
            {growthSummary.frequentWeak.length > 0 && (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-border py-3">
                <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0" />
                <p className="text-xs text-muted-foreground">
                  {t("frequentWeakLabel")}：
                  {growthSummary.frequentWeak.map((k) => tDimensions(k as Parameters<typeof tDimensions>[0])).join("、")}
                </p>
                <Link href="/training-center" prefetch={false} onClick={() => track("click_cta", { location: "history_weak_train" })}>
                  <Button size="sm" className="rounded-lg h-7 text-xs gap-1 bg-primary text-primary-foreground hover:bg-primary/90">
                    <Dumbbell className="w-3 h-3" />{t("trainNow")}
                  </Button>
                </Link>
              </div>
            )}
            <div className="flex items-center gap-3 mt-3">
              <Link href={guidance.primaryHref} prefetch={false} onClick={() => track("click_cta", { location: "history_next" })}>
                <Button size="sm" className="rounded-lg h-8 text-xs gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90">
                  <ArrowRight className="w-3 h-3" />{t(guidance.primaryLabelKey as Parameters<typeof t>[0])}
                </Button>
              </Link>
              <Link href="/training-center" prefetch={false}>
                <Button variant="outline" size="sm" className="rounded-lg h-8 text-xs gap-1.5">
                  <Dumbbell className="w-3 h-3" />{t("trainingCenter")}
                </Button>
              </Link>
            </div>
          </div>
        )}

        {loading ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">{tCommon("loading")}</p>
        ) : error ? (
          <p role="alert" className="py-6 text-sm text-destructive">{error}</p>
        ) : records.length === 0 ? (
          <div className="workspace-empty">
            <h2>{t("noRecords")}</h2>
            <div className="workspace-empty-action">
              <Link href="/resume" className="workspace-primary-link" prefetch={false}>{t("startFirstReview")}</Link>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="border-b border-border pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  aria-pressed={sortMode === "time"}
                  variant={sortMode === "time" ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => setSortMode("time")}
                  className="rounded-lg text-xs"
                >
                  {t("sortByTime")}
                </Button>
                <Button
                  aria-pressed={sortMode === "score"}
                  variant={sortMode === "score" ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => setSortMode("score")}
                  className="rounded-lg text-xs"
                >
                  {t("sortByScore")}
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              {sorted.map((r) => {
                const isExpanded = expandedId === r.id;
                const analysis = r.analysis;
                const view = recordViews.get(r.id);
                const strengths = view?.strengths ?? [];
                const weaknesses = view?.weaknesses ?? [];
                const comparison = view?.comparison ?? null;
                const drillTasks = view?.drillTasks ?? [];
                const drillWithCompletion = isExpanded && drillTasks.length > 0 && analysis
                  ? getDrillCompletion(analysis.id, drillTasks)
                  : [];
                const completedCount = drillWithCompletion.filter((d) => d.completed).length;

                return (
                  <div key={r.id} id={`record-${r.id}`} className="scroll-mt-24 border-b border-border py-4">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        className="flex min-w-0 flex-1 items-start gap-3 text-left hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => setExpandedId(isExpanded ? null : r.id)}
                      >
                        <span className="min-w-8 shrink-0 text-base font-semibold tabular-nums" aria-label={tAnalysis("overallScore")}>{r.score}</span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium break-words">{r.title}</p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
                            <span className="text-xs text-muted-foreground">
                              {new Date(r.createdAt).toLocaleString(locale)}
                            </span>
                            <span className="text-xs px-1.5 py-0.5 rounded bg-muted/30 text-muted-foreground">
                              {r.type}
                            </span>
                          </div>
                          {comparison && (
                            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                              <span className={`text-xs font-medium inline-flex items-center gap-0.5 ${comparison.scoreDiff > 0 ? "text-emerald-500" : comparison.scoreDiff < 0 ? "text-red-400" : "text-muted-foreground"}`}>
                                {comparison.scoreDiff > 0 ? (
                                  <><TrendingUp className="w-3 h-3" />{t("scoreUp", { diff: comparison.scoreDiff })}</>
                                ) : comparison.scoreDiff < 0 ? (
                                  <><TrendingDown className="w-3 h-3" />{t("scoreDown", { diff: comparison.scoreDiff })}</>
                                ) : (
                                  <><Minus className="w-3 h-3" />{t("scoreStable")}</>
                                )}
                              </span>
                              {DIMENSION_KEYS.map((key) => {
                                const diff = comparison.dimensionDiffs[key];
                                if (diff === undefined || diff === 0) return null;
                                return (
                                  <span key={key} className={`text-xs px-1.5 py-0.5 rounded ${diff > 0 ? "bg-emerald-500/10 text-emerald-500" : "bg-red-400/10 text-red-400"}`}>
                                    {tDimensions(key)}{diff > 0 ? `+${diff}` : diff}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          {!comparison && r.analysis && (
                            <div className="mt-1">
                              <span className="text-xs text-muted-foreground/50">{t("noPreviousRecord")}</span>
                            </div>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 flex-shrink-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleReAnalyze()}
                          className="h-8 w-8 rounded-lg"
                          title={t("reAnalyze")}
                        >
                          <RotateCcw className="w-4 h-4 text-muted-foreground" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleDelete(r)}
                          disabled={deleting}
                          className="h-8 w-8 rounded-lg"
                          title={t("deleteRecord")}
                        >
                          <Trash2 className={`w-4 h-4 ${confirmDeleteId === r.id ? "text-red-500" : "text-muted-foreground"}`} />
                        </Button>
                      </div>
                    </div>

                    {confirmDeleteId === r.id && (
                      <div className="mt-3 pt-3 border-t border-border/50 flex items-center justify-between animate-fade-in">
                        <p className="text-xs text-muted-foreground">{t("confirmDelete")}</p>
                        <div className="flex gap-2">
                          <Button variant="outline" size="sm" onClick={() => setConfirmDeleteId(null)} disabled={deleting} className="rounded-lg text-xs h-7">
                            {t("cancel")}
                          </Button>
                          <Button variant="destructive" size="sm" onClick={() => handleDelete(r)} disabled={deleting} className="rounded-lg text-xs h-7">
                            {t("confirmDeleteBtn")}
                          </Button>
                        </div>
                      </div>
                    )}

                    {isExpanded && analysis && (
                      <div className="mt-4 space-y-5 border-l-2 border-border pl-4">
                        <div>
                          <SectionHeader
                            icon={<Clock className="w-4 h-4" />}
                            title={t("analysisDetail")}
                          />
                          <div className="grid grid-cols-2 gap-x-5 gap-y-2 border-t border-border pt-3 sm:grid-cols-3">
                            <div className="min-w-0 py-1">
                              <p className="text-xs text-muted-foreground">{tAnalysis("overallScore")}</p>
                              <p className="text-lg font-bold">{analysis.overallScore}</p>
                            </div>
                            <div className="min-w-0 py-1">
                              <p className="text-xs text-muted-foreground">{tDimensions("logic")}</p>
                              <p className="text-lg font-bold">{analysis.logic}</p>
                            </div>
                            <div className="min-w-0 py-1">
                              <p className="text-xs text-muted-foreground">{tDimensions("expression")}</p>
                              <p className="text-lg font-bold">{analysis.expression}</p>
                            </div>
                            <div className="min-w-0 py-1">
                              <p className="text-xs text-muted-foreground">{tDimensions("professionalism")}</p>
                              <p className="text-lg font-bold">{analysis.professionalism}</p>
                            </div>
                            <div className="min-w-0 py-1">
                              <p className="text-xs text-muted-foreground">{tDimensions("structure")}</p>
                              <p className="text-lg font-bold">{analysis.structure}</p>
                            </div>
                            <div className="min-w-0 py-1">
                              <p className="text-xs text-muted-foreground">{tDimensions("depth")}</p>
                              <p className="text-lg font-bold">{analysis.depth}</p>
                            </div>
                          </div>
                        </div>

                        {comparison && (
                          <div>
                            <SectionHeader
                              icon={<TrendingUp className="w-4 h-4" />}
                              title={t("compareTitle")}
                            />
                            <div className="space-y-3">
                              <div className="min-w-0 py-1">
                                <p className="text-xs text-muted-foreground">{t("compareScoreChange")}</p>
                                <p className={`text-lg font-bold inline-flex items-center gap-1 ${comparison.scoreDiff > 0 ? "text-emerald-500" : comparison.scoreDiff < 0 ? "text-red-400" : "text-muted-foreground"}`}>
                                  {comparison.scoreDiff > 0 ? (
                                    <><TrendingUp className="w-4 h-4" />+{comparison.scoreDiff}</>
                                  ) : comparison.scoreDiff < 0 ? (
                                    <><TrendingDown className="w-4 h-4" />{comparison.scoreDiff}</>
                                  ) : (
                                    <><Minus className="w-4 h-4" />0</>
                                  )}
                                </p>
                              </div>
                              <div>
                                <p className="text-xs font-medium text-muted-foreground mb-2">{t("compareDimensionChange")}</p>
                                <div className="grid grid-cols-2 gap-x-5 gap-y-2 border-t border-border pt-3 sm:grid-cols-3 lg:grid-cols-5">
                                  {DIMENSION_KEYS.map((key) => {
                                    const diff = comparison.dimensionDiffs[key] || 0;
                                    return (
                                      <div key={key} className="min-w-0 py-1">
                                        <p className="text-xs text-muted-foreground">{tDimensions(key)}</p>
                                        <p className={`text-sm font-bold inline-flex items-center gap-0.5 ${diff > 0 ? "text-emerald-500" : diff < 0 ? "text-red-400" : "text-muted-foreground"}`}>
                                          {diff > 0 ? (
                                            <><TrendingUp className="w-3 h-3" />+{diff}</>
                                          ) : diff < 0 ? (
                                            <><TrendingDown className="w-3 h-3" />{diff}</>
                                          ) : (
                                            <><Minus className="w-3 h-3" />0</>
                                          )}
                                        </p>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                              {comparison.newStrengths.length > 0 && (
                                <div>
                                  <p className="text-xs font-medium text-muted-foreground mb-1.5">{t("compareNewStrengths")}</p>
                                  <ul className="list-disc space-y-1 pl-4">
                                    {comparison.newStrengths.map((s, i) => (
                                      <li key={i} className="text-sm leading-relaxed text-foreground">
                                        {s}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {comparison.improvedWeaknesses.length > 0 && (
                                <div>
                                  <p className="text-xs font-medium text-muted-foreground mb-1.5">{t("compareImprovedWeaknesses")}</p>
                                  <ul className="list-disc space-y-1 pl-4">
                                    {comparison.improvedWeaknesses.map((w, i) => (
                                      <li key={i} className="text-sm leading-relaxed text-foreground">
                                        {w}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {comparison.newWeaknesses.length > 0 && (
                                <div>
                                  <p className="text-xs font-medium text-muted-foreground mb-1.5">{t("compareNewWeaknesses")}</p>
                                  <ul className="list-disc space-y-1 pl-4">
                                    {comparison.newWeaknesses.map((w, i) => (
                                      <li key={i} className="text-sm leading-relaxed text-foreground">
                                        {w}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {strengths.length > 0 && (
                          <div>
                            <p className="text-xs font-medium text-muted-foreground mb-2">{tAnalysis("strengths")}</p>
                            <ul className="list-disc space-y-1 pl-4">
                              {strengths.map((s, i) => (
                                <li key={i} className="text-sm leading-relaxed text-foreground">
                                  {s}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {weaknesses.length > 0 && (
                          <div>
                            <p className="text-xs font-medium text-muted-foreground mb-2">{tAnalysis("weaknesses")}</p>
                            <ul className="list-disc space-y-1 pl-4">
                              {weaknesses.map((w, i) => (
                                <li key={i} className="text-sm leading-relaxed text-foreground">
                                  {w}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {analysis.nextBestAction && (
                          <div className="border-l-2 border-primary pl-3">
                            <p className="text-xs text-muted-foreground mb-1">{tAnalysis("nextBestAction")}</p>
                            <p className="text-sm font-medium">{analysis.nextBestAction}</p>
                          </div>
                        )}

                        {analysis.jdMatchScore > 0 && (
                          <div className="border-t border-border pt-3">
                            <p className="text-xs text-muted-foreground mb-1">{t("jdMatchScore")}</p>
                            <p className="text-lg font-bold text-emerald-500">{analysis.jdMatchScore}</p>
                          </div>
                        )}

                        {drillWithCompletion.length > 0 && (
                          <div>
                            <SectionHeader
                              icon={<Target className="w-4 h-4" />}
                              title={t("drillProgress")}
                            />
                            <div className="space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-xs text-muted-foreground">
                                  {t("drillCompleted", { completed: completedCount, total: drillWithCompletion.length })}
                                </span>
                                <span className="text-xs font-medium">
                                  {drillWithCompletion.length > 0 ? Math.round((completedCount / drillWithCompletion.length) * 100) : 0}%
                                </span>
                              </div>
                              <div className="h-2 rounded-full bg-muted/30 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-primary transition-all duration-500"
                                  style={{ width: `${drillWithCompletion.length > 0 ? (completedCount / drillWithCompletion.length) * 100 : 0}%` }}
                                />
                              </div>
                              <div className="space-y-1.5 mt-2">
                                {drillWithCompletion.map((task, i) => (
                                  <div key={i} className="flex items-center gap-2 text-xs">
                                    <CheckCircle2 className={`w-3.5 h-3.5 flex-shrink-0 ${task.completed ? "text-emerald-500" : "text-muted-foreground/30"}`} />
                                    <span className={task.completed ? "text-muted-foreground line-through" : ""}>{task.title}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}

                        {drillTasks.length === 0 && analysis && (
                          <div className="py-1">
                            <p className="text-xs text-muted-foreground">{t("noDrillPlan")}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {nextCursor && (
              <div className="flex justify-center pt-2">
                <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMoreRecords()}>
                  {loadingMore ? tCommon("loading") : t("loadMoreRecords")}
                </Button>
              </div>
            )}
          </div>
        )}
        </div>
      </main>
    </div>
  );
}
