"use client";

import { useState, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { SectionHeader } from "@/components/ui/glass-card";
import { Button } from "@/components/ui/button";
import { getAnalyses } from "@/lib/storage";
import { computeUserProfile } from "@/lib/user-profile";
import { getPersonaHistory } from "@/lib/rejection-debrief";
import { getRoleGapReports, getWeakPointReports, getStarStories } from "@/lib/a-level";
import type { StoredAnalysis, ScoreDimensions } from "@/lib/types";
import { Header } from "@/components/layout/header";
import { WorkspaceEmpty, WorkspaceHeading } from "@/components/layout/workspace-heading";
import { getGrowthSnapshots, getStreakDays, getTodayTasks } from "@/lib/retention";
import { TrendingUp, AlertTriangle, Briefcase, Zap, ArrowUpRight, ArrowDownRight, Minus, Target, Lightbulb, Rocket, BookOpen } from "lucide-react";
import { Building2 } from "lucide-react";
import { getCompanySessions } from "@/lib/company-style";
import { Link } from "@/i18n/navigation";
import { useTranslations, useLocale } from "next-intl";
import { trackPageView, trackPageLeave } from "@/lib/tracker";
import { DIMENSION_COLORS } from "@/lib/constants";
import { getAgentStats, AGENT_DEFINITIONS } from "@/lib/agents";
import dynamic from "next/dynamic";

// 图表库按需加载，不进入个人档案首屏包。
const AbilityRadarChart = dynamic(() => import("./profile-charts").then((module) => ({ default: module.AbilityRadarChart })), {
  ssr: false,
  loading: () => <div className="h-full" />,
});
const GrowthTrendChart = dynamic(() => import("./profile-charts").then((module) => ({ default: module.GrowthTrendChart })), {
  ssr: false,
  loading: () => <div className="h-full" />,
});

const DIMENSION_KEYS: (keyof ScoreDimensions)[] = ["logic", "expression", "professionalism", "structure", "depth"];

const PERSONALITY_MAP: Record<string, { emoji: string; nameKey: string; descKey: string }> = {
  allRounder: { emoji: "💎", nameKey: "personalityAllRounder", descKey: "personalityAllRounderDesc" },
  potential: { emoji: "🌱", nameKey: "personalityPotential", descKey: "personalityPotentialDesc" },
  balanced: { emoji: "⚖️", nameKey: "personalityBalanced", descKey: "personalityBalancedDesc" },
  logical: { emoji: "🧠", nameKey: "personalityLogic", descKey: "personalityLogicDesc" },
  expressive: { emoji: "🎤", nameKey: "personalityStoryteller", descKey: "personalityStorytellerDesc" },
  professional: { emoji: "🎓", nameKey: "personalityExpert", descKey: "personalityExpertDesc" },
  architect: { emoji: "🏗️", nameKey: "personalityArchitect", descKey: "personalityArchitectDesc" },
  deepThinker: { emoji: "🔮", nameKey: "personalityDeepThinker", descKey: "personalityDeepThinkerDesc" },
};

const JOB_FIT_SCORES: Record<string, (dims: ScoreDimensions) => number> = {
  tech: (d) => Math.round(d.logic * 0.35 + d.depth * 0.25 + d.professionalism * 0.2 + d.structure * 0.1 + d.expression * 0.1),
  product: (d) => Math.round(d.structure * 0.3 + d.logic * 0.25 + d.expression * 0.2 + d.depth * 0.15 + d.professionalism * 0.1),
  operation: (d) => Math.round(d.expression * 0.35 + d.structure * 0.25 + d.professionalism * 0.2 + d.logic * 0.1 + d.depth * 0.1),
  design: (d) => Math.round(d.expression * 0.3 + d.depth * 0.25 + d.structure * 0.2 + d.professionalism * 0.15 + d.logic * 0.1),
  marketing: (d) => Math.round(d.expression * 0.4 + d.structure * 0.2 + d.professionalism * 0.15 + d.depth * 0.15 + d.logic * 0.1),
  hr: (d) => Math.round(d.expression * 0.3 + d.professionalism * 0.25 + d.structure * 0.2 + d.logic * 0.15 + d.depth * 0.1),
  finance: (d) => Math.round(d.professionalism * 0.35 + d.logic * 0.25 + d.depth * 0.2 + d.structure * 0.1 + d.expression * 0.1),
  general: (d) => Math.round(d.structure * 0.25 + d.expression * 0.2 + d.logic * 0.2 + d.professionalism * 0.2 + d.depth * 0.15),
};

const NEXT_STEP_MAP: Record<string, { icon: typeof Zap; titleKey: string; descKey: string; href: string }> = {
  start_first_analysis: { icon: Target, titleKey: "actionStartAnalysis", descKey: "actionStartAnalysisDesc", href: "/" },
  complete_more_analyses: { icon: Target, titleKey: "actionMoreAnalyses", descKey: "actionMoreAnalysesDesc", href: "/" },
  try_mock_interview: { icon: Zap, titleKey: "actionMockInterview", descKey: "actionMockInterviewDesc", href: "/mock-interview" },
  improve_logic: { icon: Lightbulb, titleKey: "actionImproveLogic", descKey: "actionImproveLogicDesc", href: "/training" },
  improve_expression: { icon: Lightbulb, titleKey: "actionImproveExpression", descKey: "actionImproveExpressionDesc", href: "/training" },
  improve_professionalism: { icon: Lightbulb, titleKey: "actionImproveProfessionalism", descKey: "actionImproveProfessionalismDesc", href: "/training" },
  improve_structure: { icon: Lightbulb, titleKey: "actionImproveStructure", descKey: "actionImproveStructureDesc", href: "/training" },
  improve_depth: { icon: Lightbulb, titleKey: "actionImproveDepth", descKey: "actionImproveDepthDesc", href: "/training" },
};

export default function ProfilePage() {
  const [chartReady, setChartReady] = useState(false);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const t = useTranslations("profile");
  const tDimensions = useTranslations("dimensions");
  const tJobTypes = useTranslations("jobTypes");
  const tDashboard = useTranslations("dashboard");
  const locale = useLocale();
  const tAgents = useTranslations("agents");

  const [analyses, setAnalyses] = useState<StoredAnalysis[]>([]);
  const [agentStats, setAgentStats] = useState(() => getAgentStats());
  // Hydration 安全：agent 统计在挂载后读取（SSR 恒为零值快照）

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) setAgentStats(getAgentStats());
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    trackPageView("profile");
    return () => { trackPageLeave("profile"); };
  }, []);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (el) {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            setChartReady(true);
            ro.disconnect();
            return;
          }
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    } else {
      setChartReady(true);
    }
  }, []);

  useEffect(() => {
    const refresh = () => setAnalyses(getAnalyses());
    const resume = () => {
      if (document.visibilityState !== "hidden") refresh();
    };
    const handler = (e: StorageEvent) => {
      if (e.key === "mianjingbao_analyses" || e.key === null) refresh();
    };
    refresh();
    window.addEventListener("storage", handler);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("storage", handler);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  const profile = useMemo(() => computeUserProfile(analyses), [analyses]);

  const personaHistory = useMemo(() => getPersonaHistory(), []);

  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);

  const gapReports = useMemo(() => mounted ? getRoleGapReports() : [], [mounted]);
  const weakReports = useMemo(() => mounted ? getWeakPointReports() : [], [mounted]);
  const starStoryData = useMemo(() => mounted ? getStarStories() : [], [mounted]);

  const growthSnapshots = useMemo(() => (mounted ? getGrowthSnapshots() : []), [mounted]);
  const streakDays = useMemo(() => (mounted ? getStreakDays() : 0), [mounted]);
  const todayTasks = useMemo(() => (mounted ? getTodayTasks() : []), [mounted]);

  const companySessions = useMemo(() => mounted ? getCompanySessions() : [], [mounted]);

  const avgDimScores = useMemo(() => {
    const withDims = analyses.filter((a) => a.dimensions);
    if (withDims.length === 0) return null;
    const sum: ScoreDimensions = { logic: 0, expression: 0, professionalism: 0, structure: 0, depth: 0 };
    for (const a of withDims) {
      for (const k of DIMENSION_KEYS) {
        sum[k] += a.dimensions![k];
      }
    }
    const n = withDims.length;
    return {
      logic: Math.round(sum.logic / n),
      expression: Math.round(sum.expression / n),
      professionalism: Math.round(sum.professionalism / n),
      structure: Math.round(sum.structure / n),
      depth: Math.round(sum.depth / n),
    } as ScoreDimensions;
  }, [analyses]);

  const dimensionTrends = useMemo(() => {
    if (analyses.length < 2 || !analyses[0].dimensions || !analyses[1].dimensions) return null;
    const trends: Partial<Record<keyof ScoreDimensions, number>> = {};
    for (const k of DIMENSION_KEYS) {
      trends[k] = analyses[0].dimensions![k] - analyses[1].dimensions![k];
    }
    return trends;
  }, [analyses]);

  const radarData = useMemo(() => {
    if (!avgDimScores) return [];
    return DIMENSION_KEYS.map((k) => ({
      dimension: tDimensions(k),
      score: avgDimScores[k],
      fullMark: 100,
    }));
  }, [avgDimScores, tDimensions]);

  const lossPointData = useMemo(() => {
    const allWeaknesses = analyses.flatMap((a) => a.weaknesses);
    const weaknessCount = allWeaknesses.reduce((acc, w) => {
      acc[w] = (acc[w] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
    return Object.entries(weaknessCount)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 3)
      .map(([name, count]) => ({
        name: name.length > 20 ? name.slice(0, 20) + "..." : name,
        fullName: name,
        count,
      }));
  }, [analyses]);

  const jobFitData = useMemo(() => {
    if (!avgDimScores) return [];
    return Object.entries(JOB_FIT_SCORES)
      .map(([key, calc]) => ({
        key,
        score: calc(avgDimScores),
        label: tJobTypes(key as Parameters<typeof tJobTypes>[0]),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  }, [avgDimScores, tJobTypes]);

  const trendData = useMemo(() =>
    analyses.slice().reverse().map((a, i) => ({
      index: i + 1,
      score: a.overallScore,
      date: new Date(a.createdAt).toLocaleDateString(locale, { month: "short", day: "numeric" }),
    })),
    [analyses, locale]
  );

  const personalityInfo = profile.personalityType ? PERSONALITY_MAP[profile.personalityType] : null;

  const primaryAction = NEXT_STEP_MAP[profile.recommendedNextStep] || NEXT_STEP_MAP.start_first_analysis;

  const secondaryActions = useMemo(() => {
    const actions: { icon: typeof Zap; titleKey: string; descKey: string; href: string }[] = [];
    if (profile.recommendedNextStep !== "start_first_analysis") {
      actions.push(NEXT_STEP_MAP.start_first_analysis);
    }
    if (profile.recommendedNextStep !== "try_mock_interview") {
      actions.push(NEXT_STEP_MAP.try_mock_interview);
    }
    actions.push({ icon: Rocket, titleKey: "actionViewDashboard", descKey: "actionViewDashboardDesc", href: "/dashboard" });
    return actions.slice(0, 3);
  }, [profile.recommendedNextStep]);

  const phaseKey = `phase${profile.currentPhase.charAt(0).toUpperCase() + profile.currentPhase.slice(1)}` as Parameters<typeof t>[0];

  return (
    <div className="flex flex-col min-h-screen bg-background">
      <Header />
      <main ref={chartContainerRef} className="workspace-page workspace-document">
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />

        {analyses.length === 0 ? (
          <WorkspaceEmpty
            title={t("empty")}
            description={t("emptyDesc")}
            action={<Link href="/" className="workspace-primary-link" prefetch={false}>{t("goReview")}</Link>}
          />
        ) : (
          <>
            <section className="workspace-section">
              <div className="flex flex-wrap items-center gap-x-8 gap-y-4 mb-5">
                <div className="shrink-0 border-r border-border pr-8">
                  <p className="text-xs text-muted-foreground">{tDashboard("avgScore")}</p>
                  <p className="mt-1 text-3xl font-semibold tabular-nums">{profile.avgScore}<span className="ml-1 text-sm font-normal text-muted-foreground">/ 100</span></p>
                </div>
                <div className="min-w-[12rem] flex-1">
                  <div className="flex items-center gap-3">
                    <div>
                      <p className="text-lg font-bold">{personalityInfo ? tDashboard(personalityInfo.nameKey as Parameters<typeof tDashboard>[0]) : t("personalityUnknown")}</p>
                      <p className="text-sm text-muted-foreground mt-0.5">{personalityInfo ? tDashboard(personalityInfo.descKey as Parameters<typeof tDashboard>[0]) : ""}</p>
                    </div>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-border pt-3 sm:grid-cols-3">
                <div>
                  <p className="text-xs text-muted-foreground mb-1.5">{t("personalityStability")}</p>
                  <div className="h-2 rounded-full bg-muted/30 overflow-hidden mb-1">
                    <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${profile.personalityStability}%` }} />
                  </div>
                  <p className="text-xs font-semibold">{profile.personalityStability}%</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground mb-1.5">{t("currentPhase")}</p>
                  <p className="text-sm font-bold text-primary">{t(phaseKey)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground mb-1.5">{t("totalAnalyses")}</p>
                  <p className="text-sm font-bold">{profile.totalAnalyses}</p>
                </div>
              </div>
            </section>

            {personaHistory.length > 1 && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <TrendingUp className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-medium">{t("personaHistory")}</h3>
                </div>
                <div className="space-y-2">
                  {personaHistory.slice(-5).map((entry, i) => (
                    <div key={i} className="flex items-center gap-3 text-xs">
                      <span className="text-muted-foreground">{new Date(entry.ts).toLocaleDateString()}</span>
                      <span className="font-medium">{entry.type}</span>
                      <span className="text-muted-foreground">{entry.score}{t("scoreUnit")}</span>
                      <span className="text-muted-foreground">{entry.trigger}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {gapReports.length > 1 && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Target className="w-4 h-4 text-amber-500" />
                  <h3 className="text-sm font-medium">{t("gapTrend")}</h3>
                </div>
                <div className="space-y-2">
                  {gapReports.slice(0, 5).map((report, i) => (
                    <div key={i} className="flex items-center gap-3 text-xs">
                      <span className="text-muted-foreground">{new Date(report.ts).toLocaleDateString()}</span>
                      <span className="text-sm font-bold text-amber-500">{report.gapScore}</span>
                      <span className="text-muted-foreground line-clamp-1">{report.mostLikelyFailPoint}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {weakReports.length > 0 && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <AlertTriangle className="w-4 h-4 text-red-400" />
                  <h3 className="text-sm font-medium">{t("weakPointTrend")}</h3>
                </div>
                <div className="space-y-2">
                  {weakReports[0].top3WeakPoints.map((wp, i) => (
                    <div key={i} className="flex items-start gap-2 text-xs">
                      <span className="text-red-400 font-bold">{i + 1}</span>
                      <span className="text-muted-foreground">{wp}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {starStoryData.length > 0 && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <BookOpen className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-medium">{t("starStoryHistory")}</h3>
                </div>
                <p className="text-xs text-muted-foreground">{t("starStoryCount", { count: starStoryData.reduce((sum, d) => sum + d.stories.length, 0) })}</p>
              </div>
            )}

            {companySessions.length > 0 && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Building2 className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-medium">{t("companySessions")}</h3>
                </div>
                <div className="space-y-2">
                  {companySessions.slice(0, 5).map((session, i) => (
                    <div key={i} className="flex items-center gap-3 text-xs">
                      <span className="text-muted-foreground">{new Date(session.ts).toLocaleDateString()}</span>
                      <span className="font-medium">{session.companyName}</span>
                      <span className="text-muted-foreground">{session.styleType}</span>
                      <span className="text-sm font-bold">{session.score}{t("scoreUnit")}</span>
                    </div>
                  ))}
                </div>
                {(() => {
                  const styleCounts: Record<string, number> = {};
                  companySessions.forEach((s) => { styleCounts[s.styleType] = (styleCounts[s.styleType] || 0) + 1; });
                  const bestStyle = Object.entries(styleCounts).sort((a, b) => b[1] - a[1])[0];
                  const bestScore = companySessions.reduce((best, s) => s.score > best.score ? s : best, companySessions[0]);
                  return (
                    <div className="mt-3 pt-3 border-t border-border/30 space-y-1">
                      <p className="text-xs text-muted-foreground">{t("mostSimulatedStyle", { style: bestStyle?.[0], count: bestStyle?.[1] })}</p>
                      <p className="text-xs text-muted-foreground">{t("highestScoreCompany", { company: bestScore.companyName, score: bestScore.score })}</p>
                    </div>
                  );
                })()}
              </div>
            )}

            <section className="workspace-section">
              <SectionHeader icon={<TrendingUp className="w-5 h-5 text-primary" />} title={t("abilityRadar")} />
              <p className="text-xs text-muted-foreground mt-1 mb-5">{t("abilityRadarSubtitle")}</p>
              <div className="mt-0 grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <p className="text-xs text-muted-foreground mb-3">{t("radarChart")}</p>
                  <div className="h-[260px] min-h-[260px]">
                    {chartReady && radarData.length > 0 ? (
                      <AbilityRadarChart data={radarData} seriesName={t("abilityRadar")} />
                    ) : (
                      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">{t("noTrendData")}</div>
                    )}
                  </div>
                </div>
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground mb-1">{t("dimensionDetail")}</p>
                  {avgDimScores && DIMENSION_KEYS.map((k) => {
                    const trend = dimensionTrends?.[k] ?? 0;
                    return (
                      <div key={k} className="flex items-center gap-3">
                        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: DIMENSION_COLORS[k] }} />
                        <span className="text-xs text-muted-foreground w-14 flex-shrink-0">{tDimensions(k)}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-muted/20 overflow-hidden">
                          <div className="h-full rounded-full transition-all" style={{ width: `${avgDimScores[k]}%`, backgroundColor: DIMENSION_COLORS[k], opacity: 0.7 }} />
                        </div>
                        <span className="text-xs font-semibold w-8 text-right tabular-nums">{avgDimScores[k]}</span>
                        {trend !== 0 ? (
                          <span className={`text-[10px] flex items-center gap-0.5 ${trend > 0 ? "text-emerald-500" : "text-red-500"}`}>
                            {trend > 0 ? <ArrowUpRight className="w-2.5 h-2.5" /> : <ArrowDownRight className="w-2.5 h-2.5" />}
                            {Math.abs(trend)}
                          </span>
                        ) : (
                          <Minus className="w-2.5 h-2.5 text-muted-foreground/40" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {lossPointData.length > 0 && (
              <section className="workspace-section">
                <SectionHeader icon={<AlertTriangle className="w-5 h-5 text-amber-500" />} title={t("lossTrend")} />
                <div className="mt-4 space-y-4">
                  {lossPointData.map((item, i) => (
                    <div key={i} className="flex items-start gap-3">
                      <div className="w-5 shrink-0 pt-0.5 text-muted-foreground">
                        <span className="text-xs font-medium">{i + 1}</span>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium truncate">{item.fullName}</p>
                          <span className="text-xs text-amber-500 font-semibold flex-shrink-0 ml-2">{item.count}x</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-muted/30 mt-1.5 overflow-hidden">
                          <div className="h-full rounded-full bg-amber-500/70 transition-all" style={{ width: `${Math.round((item.count / (lossPointData[0]?.count || 1)) * 100)}%` }} />
                        </div>
                        <p className="text-xs text-muted-foreground mt-1">{t("lossSuggestion", { index: i + 1 })}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {jobFitData.length > 0 && (
              <section className="workspace-section">
                <SectionHeader icon={<Briefcase className="w-5 h-5 text-primary" />} title={t("jobFit")} />
                <div className="mt-4 space-y-4">
                  {jobFitData.map((job) => (
                    <div key={job.key} className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-sm font-medium">{job.label}</span>
                          <span className="text-sm font-bold text-primary">{job.score}%</span>
                        </div>
                        <div className="h-2 rounded-full bg-muted/30 overflow-hidden">
                          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${job.score}%` }} />
                        </div>
                      </div>
                    </div>
                  ))}
                  <Link href="/training" prefetch={false}>
                    <Button variant="outline" className="mt-2">{t("viewTrainingPlan")}</Button>
                  </Link>
                </div>
              </section>
            )}

            <section className="workspace-section">
              <SectionHeader icon={<TrendingUp className="w-5 h-5 text-emerald-500" />} title={t("growthTrend")} />
              <p className="text-xs text-muted-foreground mt-1 mb-5">{t("growthTrendSubtitle")}</p>
              <div className="mt-0">
                <div className="h-[240px] min-h-[240px]">
                  {chartReady && trendData.length > 1 ? (
                    <GrowthTrendChart data={trendData} seriesName={t("scoreTrend")} />
                  ) : (
                    <div className="flex items-center justify-center h-full text-sm text-muted-foreground">{t("noTrendData")}</div>
                  )}
                </div>
                {profile.recentProgress !== 0 && (
                  <div className="mt-3 flex items-center gap-2">
                    {profile.recentProgress > 0 ? (
                      <>
                        <ArrowUpRight className="w-4 h-4 text-emerald-500" />
                        <span className="text-sm text-emerald-500 font-semibold">{t("scoreUp")} +{profile.recentProgress}</span>
                      </>
                    ) : (
                      <>
                        <ArrowDownRight className="w-4 h-4 text-red-500" />
                        <span className="text-sm text-red-500 font-semibold">{t("scoreDown")} {profile.recentProgress}</span>
                      </>
                    )}
                  </div>
                )}
                {profile.recentProgress === 0 && analyses.length >= 2 && (
                  <div className="mt-3 flex items-center gap-2">
                    <Minus className="w-4 h-4 text-muted-foreground" />
                    <span className="text-sm text-muted-foreground">{t("scoreStable")}</span>
                  </div>
                )}
              </div>
            </section>

            <section className="workspace-section">
              <SectionHeader icon={<Zap className="w-5 h-5 text-primary" />} title={t("recommendedActions")} />
              <div className="mt-4">
                <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4">
                  <div className="max-w-prose">
                    <p className="text-sm font-semibold">{t(primaryAction.titleKey as Parameters<typeof t>[0])}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{t(primaryAction.descKey as Parameters<typeof t>[0])}</p>
                  </div>
                  <Link href={primaryAction.href} className="workspace-primary-link" prefetch={false}>
                    {t("goBtn")}
                  </Link>
                </div>
                <div className="mt-4 space-y-2">
                  <p className="text-xs text-muted-foreground font-medium">{t("nextSteps")}</p>
                  {secondaryActions.map((action, i) => (
                    <div key={i} className="flex items-start gap-3 border-t border-border py-3">
                      <action.icon className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{t(action.titleKey as Parameters<typeof t>[0])}</p>
                        <p className="text-xs text-muted-foreground">{t(action.descKey as Parameters<typeof t>[0])}</p>
                      </div>
                      <Link href={action.href} prefetch={false}>
                        <Button variant="ghost" size="sm" className="rounded-lg text-xs">{t("goBtn")}</Button>
                      </Link>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </>
        )}

        {analyses.length > 0 && (
          <div className="w-full">
            <section className="workspace-section">
              <SectionHeader icon={<Zap className="w-4 h-4" />} title={tAgents("title")} />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
                <div className="min-w-0 border-t border-border py-3">
                  <p className="text-[10px] text-muted-foreground">{tAgents("mostStable")}</p>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span className="text-xs font-medium">{agentStats.mostFailedAgent ? AGENT_DEFINITIONS[agentStats.mostFailedAgent]?.name || "—" : tAgents("allStable")}</span>
                  </div>
                </div>
                <div className="min-w-0 border-t border-border py-3">
                  <p className="text-[10px] text-muted-foreground">{tAgents("mostEffective")}</p>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span className="text-xs font-medium">{agentStats.bestPerformingAgent ? AGENT_DEFINITIONS[agentStats.bestPerformingAgent]?.name || "—" : "—"}</span>
                  </div>
                </div>
                <div className="min-w-0 border-t border-border py-3">
                  <p className="text-[10px] text-muted-foreground">{tAgents("mostHelpful")}</p>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span className="text-xs font-medium">{agentStats.totalRuns} {tAgents("runCount")}</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {analyses.length > 0 && (
          <div className="w-full">
            <section className="workspace-section">
              <SectionHeader icon={<TrendingUp className="w-5 h-5 text-primary" />} title={t("growthTrackTitle")} />
              <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="min-w-0 border-t border-border pt-3">
                  <p className="text-lg font-semibold tabular-nums">{streakDays}</p>
                  <p className="text-[10px] text-muted-foreground">{t("streakDaysLabel")}</p>
                </div>
                <div className="min-w-0 border-t border-border pt-3">
                  <p className="text-lg font-semibold tabular-nums">{todayTasks.filter(t => t.done).length}/{todayTasks.length}</p>
                  <p className="text-[10px] text-muted-foreground">{t("todayTasksLabel")}</p>
                </div>
                <div className="min-w-0 border-t border-border pt-3">
                  <p className="text-lg font-semibold tabular-nums">{analyses.length}</p>
                  <p className="text-[10px] text-muted-foreground">{t("totalAnalysesLabel")}</p>
                </div>
                <div className="min-w-0 border-t border-border pt-3">
                  <p className="text-lg font-semibold tabular-nums">{growthSnapshots.length}</p>
                  <p className="text-[10px] text-muted-foreground">{t("growthRecordsLabel")}</p>
                </div>
              </div>
              {growthSnapshots.length >= 2 && (
                <div className="mt-4">
                  <p className="text-xs text-muted-foreground mb-2">{t("scoreTrendLabel")}</p>
                  <div className="flex items-end gap-1 h-16">
                    {growthSnapshots.slice(-14).map((s, i) => (
                      <div key={i} className="flex-1 rounded-t transition-all" style={{
                        height: `${Math.max(8, (s.avgScore / 100) * 100)}%`,
                        backgroundColor: s.avgScore >= 75 ? "#10b981" : s.avgScore >= 50 ? "#f59e0b" : "#ef4444",
                        opacity: 0.6 + (i / growthSnapshots.length) * 0.4,
                      }} />
                    ))}
                  </div>
                  <div className="flex justify-between mt-1">
                    <span className="text-[9px] text-muted-foreground">{t("earlyStage")}</span>
                    <span className="text-[9px] text-muted-foreground">{t("recentStage")}</span>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
