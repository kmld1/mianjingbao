"use client";

import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import {
  Sparkles, FileText, Building2, AlertTriangle, ArrowRight, TrendingUp,
  Loader2, Copy, Bookmark, RotateCcw, Mic, Share2, Target, Zap,
  ChevronDown, ChevronUp, History, Compass, Dumbbell,
  Brain, Shield, Lightbulb, Frown, Eye, CheckCircle2, Flame, Quote,
  ArrowUpRight, ArrowDownRight, Minus as TrendFlat, User, FileSearch, BookOpen
} from "lucide-react";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { PerQuestionList } from "@/components/analysis/per-question";
import { StrengthsWeaknesses } from "@/components/analysis/strengths-weaknesses";
import { Suggestions } from "@/components/analysis/suggestions";
import { DrillPlanView } from "@/components/analysis/drill-plan";
import { ActionPlanView } from "@/components/analysis/action-plan";
import { AnalysisSkeleton } from "@/components/analysis/analysis-skeleton";
import { AnalysisSidebar } from "@/components/analysis/analysis-sidebar";
import dynamic from "next/dynamic";
const ShareCardSelector = dynamic(() => import("@/components/share/share-card").then(m => ({ default: m.ShareCardSelector })), { ssr: false });
import { AIFallback } from "@/components/ai-fallback";
import { Button } from "@/components/ui/button";
import { VoiceOutputButton } from "@/components/ui/voice-output-button";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Link, useRouter } from "@/i18n/navigation";
import { track, trackPageView, trackPageLeave, incrementUsageCount } from "@/lib/tracker";
import { saveAnalysis, incrementUsage, getAnalyses } from "@/lib/storage";
import { saveRoleGapReport, saveWeakPointReport, saveStarStories } from "@/lib/a-level";
import { savePMFSignal } from "@/lib/growth";
import { api } from "@/lib/api-client";
import { computeUserProfile, compareAnalyses } from "@/lib/user-profile";
import type { UserProfile, AnalysisComparison } from "@/lib/user-profile";
import { useSSEAnalysis, type AnalysisStreamMeta } from "@/hooks/use-sse-analysis";
import { ensureLegacyPersonalDraftsMigrated, loadDesktopDrafts } from "@/lib/desktop-drafts-client";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { resolveAIErrorMessageKey } from "@/lib/ai-error-messages";
import { JOB_OPTIONS } from "@/lib/types";
import type { AnalysisResult, ScoreDimensions, ProviderMeta } from "@/lib/types";
import { buildAgentTrace, AGENT_DEFINITIONS } from "@/lib/agents";
import type { AgentTrace, AgentId } from "@/lib/types";
interface MatchAnalysisResult extends AnalysisResult {
  resumeHighlights?: string[];
  resumeWeaknesses?: string[];
  jdMatchScore?: number;
  jdFitPoints?: string[];
  riskPoints?: string[];
  strengtheningAdvice?: string[];
  followUpDirections?: string[];
  interviewPrepTips?: string[];
  orchestratorSummary?: string;
  keyAgentId?: AgentId;
}

interface MatchJdInput {
  jdText: string;
  companyName?: string;
  role?: string;
  jobType?: string;
}

const DIMENSION_KEYS: (keyof ScoreDimensions)[] = ["logic", "expression", "professionalism", "structure", "depth"];

function getWeakestDimension(dimensions: ScoreDimensions): keyof ScoreDimensions {
  return DIMENSION_KEYS.reduce((min, k) => dimensions[k] < dimensions[min] ? k : min, DIMENSION_KEYS[0]);
}

function getSharpComment(score: number, t: (key: string) => string): string {
  if (score >= 90) return t("sharpExcellent");
  if (score >= 75) return t("sharpGood");
  if (score >= 60) return t("sharpAverage");
  return t("sharpNeedsWork");
}

export default function AnalysisPage() {
  const router = useRouter();
  const t = useTranslations("smartAnalysis");
  const tAnalysis = useTranslations("analysis");
  const tResume = useTranslations("resumeInput");
  const tJd = useTranslations("jdInput");
  const tDimensions = useTranslations("dimensions");
  const tErr = useTranslations("errors");
  const tAgents = useTranslations("agents");

  const [result, setResult] = useState<MatchAnalysisResult | null>(null);
  const [error, setError] = useState("");
  const [analysisId, setAnalysisId] = useState("");
  const [caseId, setCaseId] = useState<string>();
  const [perQuestionExpanded, setPerQuestionExpanded] = useState(false);
  const [comparison, setComparison] = useState<AnalysisComparison | null>(null);
  const [profileForRecommend, setProfileForRecommend] = useState<UserProfile | null>(null);
  const [providerMeta, setProviderMeta] = useState<ProviderMeta | null>(null);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const [resumeText, setResumeText] = useState("");
  const [jdInput, setJdInput] = useState<MatchJdInput>({ jdText: "" });
  const { jdText } = jdInput;
  const resumeId = useRef("");
  const jdId = useRef("");
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(async () => {
      await ensureLegacyPersonalDraftsMigrated().catch(() => {});
      const desktop = Boolean(getDesktopBridge());
      const drafts = await loadDesktopDrafts();
      if (cancelled) return;
      if (typeof drafts?.resumeText === "string") {
        setResumeText(drafts.resumeText);
        resumeId.current = drafts.resumeId || "";
        if (!desktop) {
          try {
            if (drafts.resumeId) localStorage.setItem("mianjingbao_resume_id", drafts.resumeId);
            else localStorage.removeItem("mianjingbao_resume_id");
          } catch {}
        }
      } else if (desktop && drafts) {
        setResumeText("");
        resumeId.current = "";
      } else {
        try {
          setResumeText(localStorage.getItem("mianjingbao_resume_text") || "");
          resumeId.current = drafts ? localStorage.getItem("mianjingbao_resume_id") || "" : "";
        } catch {}
      }
      if (drafts?.jd && typeof drafts.jd === "object") {
        const input: MatchJdInput = { jdText: typeof drafts.jd.content === "string" ? drafts.jd.content : "" };
        if (typeof drafts.jd.company === "string") input.companyName = drafts.jd.company;
        if (typeof drafts.jd.position === "string") input.role = drafts.jd.position;
        const category = drafts.jd.category;
        if (typeof category === "string" && JOB_OPTIONS.some((job) => job.value === category)) {
          input.jobType = category;
        }
        setJdInput(input);
        jdId.current = drafts.jdId || "";
        if (!desktop) {
          try {
            if (drafts.jdId) localStorage.setItem("mianjingbao_jd_id", drafts.jdId);
            else localStorage.removeItem("mianjingbao_jd_id");
          } catch {}
        }
        return;
      }
      if (desktop && drafts) {
        setJdInput({ jdText: "" });
        jdId.current = drafts.jdId || "";
        return;
      }
      try {
        const raw = localStorage.getItem("mianjingbao_jd_content") || "";
        jdId.current = drafts ? localStorage.getItem("mianjingbao_jd_id") || "" : "";
        try {
          const draft = JSON.parse(raw) as Record<string, unknown> | null;
          const input: MatchJdInput = { jdText: typeof draft?.content === "string" ? draft.content : raw };
          if (typeof draft?.company === "string") input.companyName = draft.company;
          if (typeof draft?.position === "string") input.role = draft.position;
          const category = draft?.category;
          if (typeof category === "string" && JOB_OPTIONS.some((job) => job.value === category)) {
            input.jobType = category;
          }
          setJdInput(input);
        } catch {
          setJdInput({ jdText: raw });
        }
      } catch {}
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    trackPageView("analysis");
    return () => { trackPageLeave("analysis"); };
  }, []);

  const handleSuccess = useCallback((data: Record<string, unknown>, meta?: AnalysisStreamMeta) => {
    const r = (data.result || data) as MatchAnalysisResult;
    const id = meta?.dbId || `analysis-${Date.now()}`;
    setAnalysisId(id);
    setCaseId(meta?.caseId);
    setResult(r);
    if ((data as Record<string, unknown>).providerMeta) {
      setProviderMeta((data as Record<string, unknown>).providerMeta as ProviderMeta);
    }
    track("view_result", { score: r.overallScore });
    toast.success(t("complete"));
    savePMFSignal({ ts: new Date().getTime(), type: "activation", detail: "completed_analysis" });
    api.tracking.eventLog("activation", { detail: "completed_analysis", score: r.overallScore }).catch(() => {});

    saveAnalysis({
      id,
      createdAt: new Date().toISOString(),
      jobType: r.jobType || "general",
      overallScore: r.overallScore,
      dimensions: r.dimensions,
      summary: r.summary,
      strengths: r.strengths,
      weaknesses: r.weaknesses,
      transcript: resumeText,
      drillPlan: r.drillPlan,
      nextBestAction: r.nextBestAction,
    });

    if (r.roleGapReport) saveRoleGapReport(r.roleGapReport);
    if (r.weakPointReport) saveWeakPointReport(r.weakPointReport);
    if (r.starStories && r.starStories.length > 0) saveStarStories(r.starStories);

    setTimeout(() => {
      const analyses = getAnalyses();
      if (analyses.length >= 2) {
        setComparison(compareAnalyses(analyses[0], analyses[1]));
      }
      if (analyses.length >= 1) {
        setProfileForRecommend(computeUserProfile(analyses));
      }
    }, 100);
  }, [t, resumeText]);

  const handleError = useCallback((errorKey: string) => {
    // 双保险：错误码先经白名单解析，未知码归一为通用文案，杜绝 MISSING_MESSAGE
    const msg = tErr(resolveAIErrorMessageKey(errorKey) as Parameters<typeof tErr>[0]);
    setError(msg);
    toast.error(msg);
  }, [tErr]);

  const { analyzing, streamingText, analyze, cancel } = useSSEAnalysis({
    endpoint: "/api/match-analysis",
    onSuccess: handleSuccess,
    onError: handleError,
  });

  const handleAnalyze = () => {
    if (!resumeText || !jdText) {
      toast.error(tErr("inputTooShort" as Parameters<typeof tErr>[0]));
      return;
    }

    track("submit_analysis");
    incrementUsage();
    incrementUsageCount();
    setError("");
    setResult(null);
    setAnalysisId("");

    const input: Record<string, string> = { resumeText, ...jdInput };
    if (resumeId.current) input.resumeId = resumeId.current;
    if (jdId.current) input.jdId = jdId.current;
    analyze(input);
  };

  const handleReAnalyze = () => {
    track("click_reanalyze");
    setResult(null);
    setError("");
    setAnalysisId("");
  };

  const handleCopy = async () => {
    if (!result) return;
    track("click_copy");

    const dimLines = result.dimensions
      ? Object.entries(result.dimensions).map(([k, v]) => `- ${tDimensions(k as Parameters<typeof tDimensions>[0])}: ${v}`).join("\n")
      : "";

    const sections = [
      `${tAnalysis("overallScore")}: ${result.overallScore}${tAnalysis("points")}`,
      dimLines ? `\n${tAnalysis("dimensionScores")}:\n${dimLines}` : "",
      result.jdMatchScore !== undefined ? `\n${t("jdMatchScore")}: ${result.jdMatchScore}${tAnalysis("points")}` : "",
      "",
      result.summary,
      "",
      `${t("resumeHighlights")}:`,
      ...(result.resumeHighlights || []).map((h) => `- ${h}`),
      "",
      `${t("resumeWeaknesses")}:`,
      ...(result.resumeWeaknesses || []).map((w) => `- ${w}`),
      "",
      `${t("jdFitPoints")}:`,
      ...(result.jdFitPoints || []).map((p) => `- ${p}`),
      "",
      `${t("riskPoints")}:`,
      ...(result.riskPoints || []).map((r) => `- ${r}`),
      "",
      `${t("strengtheningAdvice")}:`,
      ...(result.strengtheningAdvice || []).map((a) => `- ${a}`),
      "",
      `${t("followUpDirections")}:`,
      ...(result.followUpDirections || []).map((d) => `- ${d}`),
      "",
      `${t("interviewPrepTips")}:`,
      ...(result.interviewPrepTips || []).map((tip) => `- ${tip}`),
    ];

    if (result.personalityProfile) {
      sections.push("", `${tAnalysis("personalityCard")}: ${result.personalityProfile.name}`);
      sections.push(`${tAnalysis("passProbability")}: ${result.personalityProfile.passProbability}%`);
    }

    if (result.interviewerCritique) {
      sections.push("", `${tAnalysis("interviewerCritique")}:`);
      sections.push(`${tAnalysis("roast")}: ${result.interviewerCritique.roast}`);
    }

    if (result.shareCardCopy) {
      sections.push("", `${tAnalysis("shareCardCopy")}: ${result.shareCardCopy}`);
    }

    try {
      await navigator.clipboard.writeText(sections.join("\n"));
      toast.success(tAnalysis("copied"));
    } catch {
      toast.error(tErr("serviceError"));
    }
  };

  const handleSaveToGrowth = () => {
    if (!result) return;
    track("click_save");
    toast.success(tAnalysis("saved"));
  };

  const resumePreview = resumeText.slice(0, 200) + (resumeText.length > 200 ? "..." : "");
  const jdPreview = jdText.slice(0, 200) + (jdText.length > 200 ? "..." : "");
  const caseQuery = caseId ? `?caseId=${encodeURIComponent(caseId)}` : "";
  const mockInterviewHref = `/mock-interview${caseQuery}`;
  const trainingHref = `/training-center${caseQuery}`;
  const weakestDim = result?.dimensions ? getWeakestDimension(result.dimensions) : null;
  const sharpComment = result ? getSharpComment(result.overallScore, t) : "";
  const topWeakness = result ? (result.weaknesses?.[0] || (weakestDim ? `${tDimensions(weakestDim)} · ${tAnalysis("drillSuggestion")}` : result.riskPoints?.[0]) || result.summary) : "";
  const topSuspicion = result ? (result.interviewerCritique?.suspicions?.[0] || result.interviewerCritique?.followUpTriggers?.[0] || result.riskPoints?.[0] || topWeakness) : "";
  const nextTraining = result ? (result.nextBestAction || result.trainingPlan?.tasks?.[0]?.task || result.strengtheningAdvice?.[0] || tAnalysis("fallbackNextTraining")) : "";
  return (
    <div className="flex flex-col min-h-screen bg-background">
      <Header />

      <main className="workspace-page workspace-document">
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />

        {mounted && !result && !analyzing && (
          <div className="max-w-[820px]">
            <section className="workspace-section flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 basis-[300px]">
                <h2 className="text-sm font-semibold">{tResume("title")}</h2>
                <p className="mt-1.5 line-clamp-3 max-w-[68ch] whitespace-pre-line break-words text-sm leading-relaxed text-muted-foreground">{resumeText ? resumePreview : t("noResume")}</p>
              </div>
              <Link href="/resume" prefetch={false} className="workspace-text-link pt-0.5">
                {t("goToResume")}<ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </section>
            <section className="workspace-section flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 basis-[300px]">
                <h2 className="text-sm font-semibold">{tJd("title")}</h2>
                <p className="mt-1.5 line-clamp-3 max-w-[68ch] whitespace-pre-line break-words text-sm leading-relaxed text-muted-foreground">{jdText ? jdPreview : t("noJd")}</p>
              </div>
              <Link href="/jd" prefetch={false} className="workspace-text-link pt-0.5">
                {t("goToJd")}<ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </section>
            {resumeText && jdText && (
              <div className="workspace-section">
                <div className="workspace-controls">
                  <Button onClick={handleAnalyze}>{tJd("startAnalysis")}</Button>
                </div>
                {error && <AIFallback error={error} onRetry={handleAnalyze} />}
              </div>
            )}
          </div>
        )}

        {analyzing && (
          <div className="max-w-[820px]">
            <div className="workspace-section flex flex-wrap items-center justify-between gap-3">
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />{t("analyzing")}</p>
              <Button variant="outline" size="sm" onClick={cancel}>{t("later")}</Button>
            </div>
            <AnalysisSkeleton />
            {streamingText && (
              <section className="workspace-section">
                <p className="text-xs font-medium text-muted-foreground mb-2">{tAnalysis("streamingHint")}</p>
                <p className="max-w-[72ch] text-sm text-muted-foreground whitespace-pre-wrap break-words leading-relaxed">{streamingText}</p>
              </section>
            )}
          </div>
        )}

        {result && !analyzing && (
          <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_245px]">
          <div className="min-w-0">
            <section className="pb-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{tAnalysis("resultOneLine")}</h2>
                <VoiceOutputButton text={result.summary} size="sm" variant="ghost" />
              </div>
              <p className="mt-2 max-w-[60ch] break-words text-lg font-semibold leading-relaxed">{result.interviewerCritique?.roast || result.summary}</p>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{sharpComment}</p>
              <dl className="mt-5 divide-y divide-border border-y border-border">
                <div className="grid gap-1.5 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
                  <dt className="text-sm font-medium">{tAnalysis("biggestWeakness")}</dt>
                  <dd className="break-words text-sm leading-relaxed text-muted-foreground">{topWeakness}</dd>
                </div>
                <div className="grid gap-1.5 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
                  <dt className="text-sm font-medium">{tAnalysis("biggestSuspicion")}</dt>
                  <dd className="break-words text-sm leading-relaxed text-muted-foreground">{topSuspicion}</dd>
                </div>
              </dl>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 basis-[250px]">
                  <p className="text-xs font-medium text-muted-foreground">{tAnalysis("nextTraining")}</p>
                  <p className="mt-1 break-words text-sm font-medium leading-relaxed">{nextTraining}</p>
                </div>
                <Link href={trainingHref} prefetch={false} className="workspace-primary-link" onClick={() => track("click_cta", { location: "result_first_screen_training" })}>
                  {tAnalysis("startTraining")}
                </Link>
              </div>
            </section>

            {result.orchestratorSummary && (
              <div className="flex items-start gap-2 pb-4 text-muted-foreground">
                <Zap className="w-3.5 h-3.5 text-primary" />
                <p className="text-xs text-primary/80">{result.orchestratorSummary}</p>
              </div>
            )}

            {result.keyAgentId && AGENT_DEFINITIONS[result.keyAgentId as AgentId] && (
              <div className="flex items-start gap-2 pb-4 text-muted-foreground">
                <span className="text-sm">{AGENT_DEFINITIONS[result.keyAgentId as AgentId].icon}</span>
                <p className="text-xs text-amber-500/80">
                  {tAgents("keyInsight", { agent: AGENT_DEFINITIONS[result.keyAgentId as AgentId].name })}
                </p>
              </div>
            )}

            {result.avatarFeedback && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <User className="w-4 h-4 text-muted-foreground" />
                  <h3 className="font-semibold text-sm">{tAnalysis("interviewerAvatar")}</h3>
                </div>
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="p-2">
                      <p className="text-xs text-muted-foreground">{tAnalysis("bestPerformanceStyle")}</p>
                      <p className="text-sm font-medium text-[color:var(--success)]">{result.avatarFeedback.bestPerformanceStyle}</p>
                    </div>
                    <div className="p-2">
                      <p className="text-xs text-muted-foreground">{tAnalysis("worstPerformanceStyle")}</p>
                      <p className="text-sm font-medium text-[color:var(--destructive)]">{result.avatarFeedback.worstPerformanceStyle}</p>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">{result.avatarFeedback.interviewerSummary}</p>
                </div>
              </section>
            )}

            {comparison && (
              <section className="workspace-section">
                <div className="relative">
                  <div className="flex items-center gap-2 mb-4">
                    <History className="w-4 h-4 text-[#2997ff]" />
                    <h3 className="font-semibold text-sm">{t("compareTitle")}</h3>
                  </div>

                  <div className="mb-3 border-b border-border pb-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">{t("compareScoreChange")}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-lg font-bold ${comparison.scoreDiff > 0 ? "text-emerald-400" : comparison.scoreDiff < 0 ? "text-red-400" : "text-muted-foreground"}`}>
                          {comparison.scoreDiff > 0 ? `+${comparison.scoreDiff}` : comparison.scoreDiff}
                        </span>
                        {comparison.scoreDiff > 0 && <ArrowUpRight className="w-4 h-4 text-emerald-400" />}
                        {comparison.scoreDiff < 0 && <ArrowDownRight className="w-4 h-4 text-red-400" />}
                        {comparison.scoreDiff === 0 && <TrendFlat className="w-4 h-4 text-muted-foreground" />}
                      </div>
                    </div>
                  </div>

                  {comparison.dimensionDiffs && Object.keys(comparison.dimensionDiffs).length > 0 && (
                    <div className="mb-3">
                      <p className="text-xs font-medium text-muted-foreground mb-2">{t("compareDimensionChange")}</p>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {DIMENSION_KEYS.map((k) => {
                          const diff = comparison.dimensionDiffs[k] || 0;
                          return (
                            <div key={k} className="text-center">
                              <p className="text-xs text-muted-foreground mb-0.5">{tDimensions(k)}</p>
                              <div className="flex items-center justify-center gap-0.5">
                                <span className={`text-xs font-bold ${diff > 0 ? "text-emerald-400" : diff < 0 ? "text-red-400" : "text-muted-foreground"}`}>
                                  {diff > 0 ? `+${diff}` : diff}
                                </span>
                                {diff > 0 && <ArrowUpRight className="w-2.5 h-2.5 text-emerald-400" />}
                                {diff < 0 && <ArrowDownRight className="w-2.5 h-2.5 text-red-400" />}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {comparison.newStrengths.length > 0 && (
                    <div className="mb-2">
                      <p className="text-xs font-semibold text-emerald-400 mb-1.5">{t("compareNewStrengths")}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {comparison.newStrengths.map((s, i) => (
                          <span key={i} className="text-xs leading-relaxed text-muted-foreground">{s}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  {comparison.improvedWeaknesses.length > 0 && (
                    <div className="mb-2">
                      <p className="text-xs font-semibold text-blue-400 mb-1.5">{t("compareImprovedWeaknesses")}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {comparison.improvedWeaknesses.map((w, i) => (
                          <span key={i} className="text-xs leading-relaxed text-muted-foreground">{w}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  {comparison.newWeaknesses.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold text-amber-400 mb-1.5">{t("compareNewWeaknesses")}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {comparison.newWeaknesses.map((w, i) => (
                          <span key={i} className="text-xs leading-relaxed text-muted-foreground">{w}</span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

            {result.interviewerCritique && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Eye className="w-4 h-4 text-red-400" />
                  <h3 className="font-semibold text-sm">{tAnalysis("interviewerCritique")}</h3>
                  <VoiceOutputButton text={result.interviewerCritique.roast} size="sm" variant="ghost" />
                </div>

                <div className="mb-4 border-l border-border pl-3">
                  <Quote className="w-5 h-5 text-red-400/40 mb-2" />
                  <p className="text-lg font-bold leading-relaxed">
                    &ldquo;{result.interviewerCritique.roast}&rdquo;
                  </p>
                </div>

                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-red-400 mb-1.5 flex items-center gap-1.5">
                      <Frown className="w-3 h-3" />{tAnalysis("lossPoints")}
                    </p>
                    <ul className="space-y-1">
                      {result.interviewerCritique.lossPoints.map((p, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <span className="w-1 h-1 rounded-full bg-red-400 mt-2 flex-shrink-0" />{p}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-amber-400 mb-1.5 flex items-center gap-1.5">
                      <AlertTriangle className="w-3 h-3" />{tAnalysis("followUpTriggers")}
                    </p>
                    <ul className="space-y-1">
                      {result.interviewerCritique.followUpTriggers.map((p, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <span className="w-1 h-1 rounded-full bg-amber-400 mt-2 flex-shrink-0" />{p}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-orange-400 mb-1.5 flex items-center gap-1.5">
                      <Shield className="w-3 h-3" />{tAnalysis("suspicions")}
                    </p>
                    <ul className="space-y-1">
                      {result.interviewerCritique.suspicions.map((p, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <span className="w-1 h-1 rounded-full bg-orange-400 mt-2 flex-shrink-0" />{p}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <p className="text-xs font-semibold text-emerald-400 mb-1.5 flex items-center gap-1.5">
                      <Lightbulb className="w-3 h-3" />{tAnalysis("improvements")}
                    </p>
                    <ul className="space-y-1">
                      {result.interviewerCritique.improvements.map((p, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <span className="w-1 h-1 rounded-full bg-emerald-400 mt-2 flex-shrink-0" />{p}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {result.interviewerCritique?.roast && (
              <div className="workspace-section">
                <p className="text-sm font-medium text-amber-500">&ldquo;{result.interviewerCritique.roast}&rdquo;</p>
              </div>
            )}

            {result.emotionFeedback && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Brain className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-medium">{tAnalysis("emotionFeedback")}</h3>
                </div>
                <div className="grid grid-cols-2 gap-3 mb-2">
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{tAnalysis("confidenceLevel")}</p>
                    <p className="text-lg font-bold">{result.emotionFeedback.confidenceLevel}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{tAnalysis("stabilityScore")}</p>
                    <p className="text-lg font-bold">{result.emotionFeedback.stabilityScore}</p>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground italic">{result.emotionFeedback.interviewerImpression}</p>
              </div>
            )}

            {result.pressurePerformance && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Flame className="w-4 h-4 text-amber-500" />
                  <h3 className="text-sm font-medium">{tAnalysis("pressurePerformance")}</h3>
                </div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs text-muted-foreground">{tAnalysis("pressureScore")}</span>
                  <span className="text-sm font-bold">{result.pressurePerformance.pressureScore}/100</span>
                </div>
                {result.pressurePerformance.brokePoints.map((bp, i) => (
                  <div key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground mb-1">
                    <span className="text-amber-500 mt-0.5">!</span>
                    <span>{bp}</span>
                  </div>
                ))}
              </div>
            )}

            {weakestDim && (
              <div className="workspace-section">
                <div className="flex items-start gap-3">
                  <div className="flex size-6 shrink-0 items-center justify-center">
                    <Zap className="w-4.5 h-4.5 text-primary" />
                  </div>
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-0.5">{t("biggestGap")}</p>
                    <p className="text-sm font-semibold">{tDimensions(weakestDim)} — {result.dimensions![weakestDim]}{tAnalysis("points")}</p>
                    <p className="text-xs text-muted-foreground mt-1">{t("gapHint")}</p>
                  </div>
                </div>
              </div>
            )}

            {result.personalityProfile && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-4">
                  <Brain className="w-4 h-4 text-muted-foreground" />
                  <h3 className="font-semibold text-sm">{tAnalysis("personalityCard")}</h3>
                </div>

                <div>
                  <h3 className="text-base font-semibold">{result.personalityProfile.name}</h3>
                  <p className="text-sm text-muted-foreground mt-0.5">{result.personalityProfile.description}</p>
                </div>

                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-emerald-400 mb-1.5">{tAnalysis("personalityStrengths")}</p>
                    <ul className="space-y-1">
                      {result.personalityProfile.strengths.map((s, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 mt-1 flex-shrink-0" />{s}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-amber-400 mb-1.5">{tAnalysis("personalityWeaknesses")}</p>
                    <ul className="space-y-1">
                      {result.personalityProfile.weaknesses.map((w, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <AlertTriangle className="w-3 h-3 text-amber-400 mt-1 flex-shrink-0" />{w}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">{tAnalysis("bestFitRoles")}:</span>
                  {result.personalityProfile.bestFitRoles.map((role, i) => (
                    <span key={i} className="text-xs leading-relaxed text-muted-foreground">{role}</span>
                  ))}
                </div>

                <div className="mt-4">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-sm font-medium">{tAnalysis("passProbability")}</span>
                    <span className="text-sm font-bold text-primary">{result.personalityProfile.passProbability}%</span>
                  </div>
                  <div className="h-2 bg-muted/20 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-1000 ease-out"
                      style={{
                        width: `${result.personalityProfile.passProbability}%`,
                        background: result.personalityProfile.passProbability >= 70
                          ? "linear-gradient(90deg, #10b981, #34d399)"
                          : result.personalityProfile.passProbability >= 40
                            ? "linear-gradient(90deg, #6366f1, #818cf8)"
                            : "linear-gradient(90deg, #f59e0b, #fbbf24)",
                      }}
                    />
                  </div>
                </div>
              </div>
            )}

            {result.trendForecast && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <TrendingUp className="w-4 h-4 text-primary" />
                  <h3 className="font-semibold text-sm">{tAnalysis("trendForecast")}</h3>
                </div>

                <div className="relative pl-4 space-y-3 before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-muted/30">
                  <div className="relative">
                    <div className="absolute left-[-13px] top-1.5 w-2 h-2 rounded-full bg-primary" />
                    <p className="text-xs font-semibold text-primary mb-0.5">{tAnalysis("shortTerm30d")}</p>
                    <p className="text-sm text-muted-foreground">{result.trendForecast.shortTerm30d}</p>
                  </div>
                  <div className="relative">
                    <div className="absolute left-[-13px] top-1.5 w-2 h-2 rounded-full bg-[#2997ff]" />
                    <p className="text-xs font-semibold text-[#2997ff] mb-0.5">{tAnalysis("midTerm90d")}</p>
                    <p className="text-sm text-muted-foreground">{result.trendForecast.midTerm90d}</p>
                  </div>
                  <div className="relative">
                    <div className="absolute left-[-13px] top-1.5 w-2 h-2 rounded-full bg-emerald-400" />
                    <p className="text-xs font-semibold text-emerald-400 mb-0.5">{tAnalysis("longTerm365d")}</p>
                    <p className="text-sm text-muted-foreground">{result.trendForecast.longTerm365d}</p>
                  </div>
                </div>

                {result.trendForecast.riskAlerts.length > 0 && (
                  <div className="mt-3 border-l border-border pl-3">
                    <p className="text-xs font-semibold text-red-400 mb-1.5 flex items-center gap-1.5">
                      <Flame className="w-3 h-3" />{tAnalysis("riskAlerts")}
                    </p>
                    <ul className="space-y-1">
                      {result.trendForecast.riskAlerts.map((a, i) => (
                        <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                          <span className="w-1 h-1 rounded-full bg-red-400 mt-2 flex-shrink-0" />{a}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {result.topLossReasons && result.topLossReasons.length > 0 && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Target className="w-4 h-4 text-red-400" />
                  <h3 className="font-semibold text-sm">{tAnalysis("topLossReasons")}</h3>
                </div>
                <ul className="space-y-2">
                  {result.topLossReasons.map((r, i) => (
                    <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                      <span className="w-5 h-5 rounded-md bg-red-500/10 flex items-center justify-center flex-shrink-0 text-xs font-bold text-red-400">{i + 1}</span>
                      {r}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {result.jdMatchScore !== undefined && (
              <section className="workspace-section">
                <div className="flex items-center justify-center gap-2 mb-3">
                  <TrendingUp className="w-4 h-4" />
                  <h3 className="font-semibold text-sm">{t("jdMatchScore")}</h3>
                </div>
                <div className="flex flex-col items-center gap-1 py-2">
                  <span className="text-5xl font-extrabold text-primary">{result.jdMatchScore}</span>
                  <span className="text-xs text-muted-foreground">{tAnalysis("points")}</span>
                </div>
              </section>
            )}

            {result.resumeHighlights && result.resumeHighlights.length > 0 && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-2">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <h3 className="font-semibold text-sm">{t("resumeHighlights")}</h3>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {result.resumeHighlights.map((h, i) => (
                    <span key={i} className="text-xs leading-relaxed text-muted-foreground">{h}</span>
                  ))}
                </div>
              </section>
            )}

            {result.resumeWeaknesses && result.resumeWeaknesses.length > 0 && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  <h3 className="font-semibold text-sm">{t("resumeWeaknesses")}</h3>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {result.resumeWeaknesses.map((w, i) => (
                    <span key={i} className="text-xs leading-relaxed text-muted-foreground">{w}</span>
                  ))}
                </div>
              </section>
            )}

            <StrengthsWeaknesses strengths={result.strengths} weaknesses={result.weaknesses} />

            {result.jdFitPoints && result.jdFitPoints.length > 0 && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-2">
                  <Building2 className="w-4 h-4 text-emerald-400" />
                  <h3 className="font-semibold text-sm">{t("jdFitPoints")}</h3>
                </div>
                <ul className="space-y-1.5">
                  {result.jdFitPoints.map((p, i) => (
                    <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                      <span className="w-1 h-1 rounded-full bg-emerald-400 mt-2 flex-shrink-0" />{p}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {result.riskPoints && result.riskPoints.length > 0 && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-2">
                  <AlertTriangle className="w-4 h-4 text-red-400" />
                  <h3 className="font-semibold text-sm">{t("riskPoints")}</h3>
                </div>
                <ul className="space-y-1.5">
                  {result.riskPoints.map((r, i) => (
                    <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                      <span className="w-1 h-1 rounded-full bg-red-400 mt-2 flex-shrink-0" />{r}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {result.strengtheningAdvice && result.strengtheningAdvice.length > 0 && (
              <Suggestions suggestions={result.strengtheningAdvice} />
            )}

            {result.followUpDirections && result.followUpDirections.length > 0 && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-2">
                  <Compass className="w-4 h-4 text-primary" />
                  <h3 className="font-semibold text-sm">{t("followUpDirections")}</h3>
                </div>
                <ul className="space-y-2">
                  {result.followUpDirections.map((d, i) => (
                    <li key={i} className="text-sm text-muted-foreground flex items-start gap-2">
                      <span className="w-5 h-5 rounded-md bg-primary/8 flex items-center justify-center flex-shrink-0 text-xs font-bold text-primary">{i + 1}</span>
                      {d}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {result.interviewPrepTips && result.interviewPrepTips.length > 0 && (
              <Suggestions suggestions={result.interviewPrepTips} />
            )}

            {result.perQuestion && result.perQuestion.length > 0 && (
              <section className="workspace-section">
                <button
                  className="w-full flex items-center justify-between"
                  onClick={() => setPerQuestionExpanded(!perQuestionExpanded)}
                >
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4" />
                    <h3 className="font-semibold text-sm">{tAnalysis("perQuestion")}</h3>
                  </div>
                  {perQuestionExpanded ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
                </button>
                {perQuestionExpanded && <div className="mt-3"><PerQuestionList questions={result.perQuestion} /></div>}
              </section>
            )}

            {result.nextBestAction && (
              <div className="workspace-section">
                <div className="flex items-start gap-3">
                  <div className="flex size-6 shrink-0 items-center justify-center">
                    <ArrowRight className="w-4.5 h-4.5 text-emerald-500" />
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-medium text-muted-foreground">{tAnalysis("nextBestAction")}</p>
                      <VoiceOutputButton text={result.nextBestAction} size="sm" variant="ghost" />
                    </div>
                    <p className="text-sm font-semibold">{result.nextBestAction}</p>
                  </div>
                </div>
              </div>
            )}

            {profileForRecommend && profileForRecommend.weakDimensions.length > 0 && (
              <div className="workspace-section">
                <div className="relative">
                  <div className="flex items-center gap-2 mb-4">
                    <Target className="w-4 h-4 text-amber-400" />
                    <h3 className="font-semibold text-sm">{t("recommendTitle")}</h3>
                  </div>

                  <div className="mb-4 border-l border-border pl-3">
                    <div className="flex items-start gap-3">
                      <div className="flex size-6 shrink-0 items-center justify-center">
                        <Zap className="w-5 h-5 text-amber-400" />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-amber-400 mb-1">{t("recommendTopIssue")}</p>
                        <p className="text-sm font-semibold">{tDimensions(profileForRecommend.weakDimensions[0] as Parameters<typeof tDimensions>[0])}</p>
                        {profileForRecommend.topLossReasons.length > 0 && (
                          <p className="text-xs text-muted-foreground mt-1">{profileForRecommend.topLossReasons[0]}</p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mb-4">
                    <p className="text-xs font-medium text-muted-foreground mb-2">{t("recommendDirection")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {profileForRecommend.weakDimensions.map((dim) => (
                        <span key={dim} className="text-xs leading-relaxed text-muted-foreground">
                          {tDimensions(dim as Parameters<typeof tDimensions>[0])}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <Link href="/training" prefetch={false} onClick={() => track("click_training", { source: "recommend" })}>
                      <Button className="gap-2">
                        <Dumbbell className="w-4 h-4" />
                        {t("recommendStartTraining")}
                      </Button>
                    </Link>
                    <Link href="/profile" prefetch={false} onClick={() => track("click_cta", { source: "recommend_profile" })}>
                      <Button variant="outline" className="gap-2">
                        <User className="w-4 h-4" />
                        {t("recommendViewProfile")}
                      </Button>
                    </Link>
                  </div>
                </div>
              </div>
            )}

            {result.trainingPlan && (
              <section className="workspace-section">
                <div className="flex items-center gap-2 mb-4">
                  <Dumbbell className="w-4 h-4 text-primary" />
                  <h3 className="font-semibold text-sm">{result.trainingPlan.title || tAnalysis("trainingPlanTitle")}</h3>
                </div>

                <div className="mb-4">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-sm text-muted-foreground">{tAnalysis("preTestScore")}: <span className="font-bold text-primary">{result.trainingPlan.preTestScore}</span></span>
                    <span className="text-sm text-muted-foreground">{tAnalysis("targetScore")}: <span className="font-bold text-emerald-400">{result.trainingPlan.targetScore}</span></span>
                  </div>
                  <div className="h-2 bg-muted/20 rounded-full overflow-hidden relative">
                    <div
                      className="h-full rounded-full bg-muted/40"
                      style={{ width: `${result.trainingPlan.preTestScore}%` }}
                    />
                    <div
                      className="absolute top-0 left-0 h-full rounded-full bg-emerald-400 opacity-25"
                      style={{ width: `${result.trainingPlan.targetScore}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground">{tAnalysis("dailyTasks")}</p>
                  {result.trainingPlan.tasks.map((task, i) => (
                    <div key={i} className="flex items-start gap-3 border-t border-border py-3">
                      <div className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
                        {task.day.replace("Day", "D")}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{task.task}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">{task.description}</p>
                      </div>
                      <span className="text-xs text-muted-foreground flex-shrink-0">{task.estimatedMinutes}min</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {!result.trainingPlan && result.drillPlan && result.drillPlan.length > 0 && (
              <DrillPlanView drills={result.drillPlan} analysisId={analysisId} />
            )}

            {result.actionPlan && (
              <ActionPlanView plan={result.actionPlan} />
            )}

            {(() => {
              const traces = buildAgentTrace(result);
              if (traces.length === 0) return null;
              return (
                <section className="workspace-section">
                  <div className="flex items-center gap-2 mb-3">
                    <Zap className="w-4 h-4 text-primary" />
                    <h3 className="font-semibold text-sm">{tAnalysis("agentTrace")}</h3>
                  </div>
                  <p className="text-xs text-muted-foreground mb-3">
                    {tAgents("orchestratorSummary", { count: traces.length })}
                  </p>
                  <div className="space-y-2">
                    {traces.map((trace: AgentTrace, i: number) => {
                      const def = AGENT_DEFINITIONS[trace.agentId];
                      return (
                        <div key={i} className="flex items-start gap-2 py-2">
                          <span className="text-sm flex-shrink-0">{def?.icon || "🤖"}</span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-medium">{trace.agentName}</span>
                              {trace.isKeyInsight && (
                                <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-amber-500/10 text-amber-500">
                                  KEY
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{trace.conclusion}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })()}

            {result.jdBreakdown && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <FileSearch className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-medium">{tAnalysis("jdBreakdown")}</h3>
                </div>
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">{tAnalysis("positionName")}</p>
                      <p className="text-sm font-semibold">{result.jdBreakdown.positionName}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">{tAnalysis("companyDirection")}</p>
                      <p className="text-sm font-semibold">{result.jdBreakdown.companyDirection}</p>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-1.5">{tAnalysis("requiredSkills")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.jdBreakdown.requiredSkills.map((s, i) => (
                        <span key={i} className="text-xs leading-relaxed text-muted-foreground">{s}</span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-1.5">{tAnalysis("interviewFocus")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.jdBreakdown.interviewFocus.map((f, i) => (
                        <span key={i} className="text-xs leading-relaxed text-muted-foreground">{f}</span>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{tAnalysis("mostValuedAbility")}</p>
                    <p className="text-sm font-medium">{result.jdBreakdown.mostValuedAbility}</p>
                  </div>
                </div>
              </div>
            )}

            {result.roleGapReport && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <Target className="w-4 h-4 text-amber-500" />
                  <h3 className="text-sm font-medium">{tAnalysis("roleGapReport")}</h3>
                  <span className="ml-auto text-sm font-bold text-amber-500">{result.roleGapReport.gapScore}/100</span>
                </div>
                <div className="mb-3 space-y-3 border-y border-border py-3">
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-muted-foreground">{tAnalysis("currentLevel")}</span>
                      <span className="font-bold tabular-nums">{result.overallScore}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-muted/40 overflow-hidden">
                      <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.min(100, result.overallScore)}%` }} />
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-muted-foreground">{tAnalysis("targetLevel")}</span>
                      <span className="font-bold text-primary tabular-nums">80</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-muted/40 overflow-hidden">
                      <div className="h-full rounded-full bg-primary" style={{ width: "80%" }} />
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground pt-1">
                    {tAnalysis("gapHint")}
                    <span className="text-amber-500 font-medium">
                      {result.overallScore >= 80 ? ` ${tAnalysis("gapReached")}` : ` ${80 - result.overallScore} 分`}
                    </span>
                  </p>
                  <Link href={trainingHref} prefetch={false} className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                    {tAnalysis("goTraining")}
                    <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-medium text-emerald-500 mb-1.5">{tAnalysis("matchedItems")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.roleGapReport.matchedItems.map((item, i) => (
                        <span key={i} className="text-xs leading-relaxed text-muted-foreground">{item}</span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-red-400 mb-1.5">{tAnalysis("highRiskGaps")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.roleGapReport.highRiskGaps.map((gap, i) => (
                        <span key={i} className="text-xs leading-relaxed text-muted-foreground">{gap}</span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-primary mb-1.5">{tAnalysis("top3SkillsToBuild")}</p>
                    <ul className="space-y-1">
                      {result.roleGapReport.top3SkillsToBuild.map((skill, i) => (
                        <li key={i} className="text-xs text-muted-foreground flex items-start gap-1.5">
                          <span className="text-primary mt-0.5">{i + 1}.</span>
                          <span>{skill}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{tAnalysis("mostLikelyFailPoint")}</p>
                    <p className="text-sm font-medium text-amber-500">{result.roleGapReport.mostLikelyFailPoint}</p>
                  </div>
                </div>
              </div>
            )}

            {result.starStories && result.starStories.length > 0 && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <BookOpen className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-medium">{tAnalysis("starStories")}</h3>
                </div>
                <div className="space-y-4">
                  {result.starStories.slice(0, 3).map((story, i) => (
                    <div key={i} className="border-t border-border py-3">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-xs leading-relaxed text-muted-foreground">{story.type}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-xs mb-2">
                        <div><span className="text-muted-foreground">S:</span> {story.situation}</div>
                        <div><span className="text-muted-foreground">T:</span> {story.task}</div>
                        <div className="col-span-2"><span className="text-muted-foreground">A:</span> {story.action}</div>
                        <div><span className="text-muted-foreground">R:</span> {story.result}</div>
                      </div>
                      <details className="text-xs">
                        <summary className="text-primary cursor-pointer">{tAnalysis("naturalVersion")}</summary>
                        <p className="mt-1 text-muted-foreground">{story.naturalVersion}</p>
                      </details>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {result.weakPointReport && (
              <div className="workspace-section">
                <div className="flex items-center gap-2 mb-3">
                  <AlertTriangle className="w-4 h-4 text-red-400" />
                  <h3 className="text-sm font-medium">{tAnalysis("weakPointReport")}</h3>
                </div>
                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-medium text-red-400 mb-1.5">{tAnalysis("top3WeakPoints")}</p>
                    {result.weakPointReport.top3WeakPoints.map((wp, i) => (
                      <div key={i} className="flex items-start gap-2 text-xs text-muted-foreground mb-1">
                        <span className="text-red-400 font-bold">{i + 1}</span>
                        <span>{wp}</span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <p className="text-xs font-medium text-amber-500 mb-1.5">{tAnalysis("bestTrainingQuestions")}</p>
                    {result.weakPointReport.bestTrainingQuestions.slice(0, 3).map((q, i) => (
                      <div key={i} className="flex items-start gap-2 text-xs text-muted-foreground mb-1">
                        <span className="text-amber-500">?</span>
                        <span>{q}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="workspace-section">
              <div className="relative">
                <h3 className="text-base font-semibold mb-2">{t("nextStepTitle")}</h3>
                <p className="text-sm text-muted-foreground mb-6">{t("nextStepDesc")}</p>
                <div className="workspace-controls">
                  <Link href={trainingHref} prefetch={false} onClick={() => track("click_training")}>
                    <Button className="gap-2">
                      <Sparkles className="w-4 h-4" />
                      {t("continueTraining")}
                    </Button>
                  </Link>
                  <Link href={mockInterviewHref} prefetch={false} onClick={() => track("click_mock_interview")}>
                    <Button variant="outline" className="gap-2">
                      <Mic className="w-4 h-4" />
                      {t("startMockInterview")}
                    </Button>
                  </Link>
                </div>
              </div>
            </div>

            <div className="workspace-controls mb-5">
              <Link href={trainingHref} prefetch={false} onClick={() => track("click_training")}>
                <Button variant="outline" className="gap-1.5 text-xs">
                  <Dumbbell className="w-3.5 h-3.5" />
                  {t("continueTraining")}
                </Button>
              </Link>
              <Link href={mockInterviewHref} prefetch={false} onClick={() => track("click_mock_interview")}>
                <Button variant="outline" className="gap-1.5 text-xs">
                  <Mic className="w-3.5 h-3.5" />
                  {t("startMockInterview")}
                </Button>
              </Link>
              <Link href="/history" prefetch={false} onClick={() => track("view_history")}>
                <Button variant="outline" className="gap-1.5 text-xs">
                  <History className="w-3.5 h-3.5" />
                  {tAnalysis("saveRecord")}
                </Button>
              </Link>
            </div>

            {result.shareCardCopy && (
              <section className="workspace-section">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <Share2 className="w-4 h-4 text-primary" />
                    <h3 className="font-semibold text-sm">{tAnalysis("shareCardCopy")}</h3>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1 text-xs"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(result.shareCardCopy!);
                        toast.success(tAnalysis("copied"));
                      } catch {
                        toast.error(tErr("serviceError"));
                      }
                    }}
                  >
                    <Copy className="w-3 h-3" />
                  </Button>
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed">{result.shareCardCopy}</p>
              </section>
            )}

            <div className="workspace-controls border-t border-border pt-4">
              <Button variant="outline" onClick={handleSaveToGrowth} className="gap-1.5 text-xs">
                <Bookmark className="w-3.5 h-3.5" />
                {t("saveToGrowth")}
              </Button>
              <Button variant="outline" onClick={handleCopy} className="gap-1.5 text-xs">
                <Copy className="w-3.5 h-3.5" />
                {t("copyResult")}
              </Button>
              <ShareCardSelector result={result} jobType={result.jobType || "general"} />
              <Button variant="outline" onClick={handleReAnalyze} className="gap-1.5 text-xs">
                <RotateCcw className="w-3.5 h-3.5" />
                {t("reAnalyze")}
              </Button>
            </div>

            {providerMeta && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground/50 mt-4 px-1">
                <Brain className="w-3 h-3" />
                <span>{t("generatedBy", { provider: providerMeta.providerId === "deepseek" ? "DeepSeek" : providerMeta.providerId === "qwen" ? "Qwen" : providerMeta.providerId })}</span>
                {providerMeta.isFallback && <span className="text-amber-500/50">{t("fallbackModel")}</span>}
              </div>
            )}
        </div>
        <AnalysisSidebar
          result={result}
          trainingPlan={{ hasPending: Boolean(result?.trainingPlan), hasAnalysis: true }}
          onContinueTraining={() => router.push(trainingHref)}
          onGenerateTraining={() => router.push(trainingHref)}
          onStartAnalysis={handleAnalyze}
        />
          </div>
        )}
      </main>
    </div>
  );
}
