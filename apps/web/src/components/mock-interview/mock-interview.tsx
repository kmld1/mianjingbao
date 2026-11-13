"use client";

import { useState, useEffect, useCallback, useSyncExternalStore, useMemo, useRef } from "react";
import type { StoredAnalysis, ScoreDimensions, PressureMode, CompanyStyleDebrief } from "@/lib/types";
import { AIFallback } from "@/components/ai-fallback";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ClipboardCheck, Loader2, ChevronRight, Target, Activity, BarChart3, BookOpen, Mic, MicOff, Volume2, Gauge, Building2, Shield, Briefcase, Flame, Settings2, Send, CircleCheck, CircleDot, Circle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { getAnalyses, unlockMockAchievement } from "@/lib/storage";
import { getRoleGapReports, getWeakPointReports } from "@/lib/a-level";
import { getCompanyProfileByName } from "@/lib/company-style";
import { InterviewTypeSelector } from "./interview-type-selector";
import styles from "./interview-workspace.module.css";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { track } from "@/lib/tracker";
import { savePMFSignal } from "@/lib/growth";
import { captureDraftEntry, loadDesktopDrafts, saveDesktopDraft } from "@/lib/desktop-drafts-client";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { useVoiceOutput } from "@/hooks/use-voice-output";
import { buildTrainingTaskContextText, type TrainingTaskContext } from "@/components/training-task/training-task-context";

type InterviewMode = "technical" | "hr" | "pressure";

interface InterviewRoundRecord {
  roundIndex: number;
  question: string;
  answer: string;
  score: number;
  feedback: string;
  improvementTip: string;
  followUpQuestion: string;
  followUpType: string;
  followUpReason: string;
}

interface InterviewReport {
  overallScore: number;
  dimensions: ScoreDimensions;
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  summary: string;
  drillPlan: Array<{ type: string; title: string; targetWeakness: string; prompt: string; evaluationCriteria: string }>;
  nextBestAction: string;
  pressurePerformance?: { pressureScore: number; brokePoints: string[]; recoveryAbility: string } | null;
  emotionFeedback?: { confidenceLevel: number; stabilityScore: number; interviewerImpression: string; confidenceAdvice: string } | null;
  roast?: string;
  trainingCreatedCount: number;
  historyRecordId: string;
  reportId?: string | null;
}

const SERVER_ANALYSES: StoredAnalysis[] = [];
let cachedAnalyses: StoredAnalysis[] | null = null;
const SESSION_STORAGE_KEY = "mianjingbao_active_interview";

function formatApiError(error: unknown, t: (key: string) => string) {
  const value = typeof error === "string" ? error : "";
  return value === "provider_timeout" ? t("timeoutError") : value;
}

function subscribeToStorage(key: string, callback: () => void) {
  const handler = (e: StorageEvent) => {
    if (e.key === key || e.key === null) {
      cachedAnalyses = null;
      callback();
    }
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}

function getAnalysesSnapshot(): StoredAnalysis[] {
  if (cachedAnalyses !== null) return cachedAnalyses;
  cachedAnalyses = getAnalyses();
  return cachedAnalyses;
}

function DimensionBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground w-14 flex-shrink-0">{label}</span>
      <div className="flex-1 h-1.5 rounded-full bg-muted/30 overflow-hidden">
        <div
          className="h-full bg-foreground/45"
          style={{ width: `${Math.min(100, value)}%` }}
        />
      </div>
      <span className="text-xs font-medium w-8 text-right">{value}</span>
    </div>
  );
}

const MODE_META: { key: InterviewMode; icon: typeof Shield }[] = [
  { key: "technical", icon: Shield },
  { key: "hr", icon: Briefcase },
  { key: "pressure", icon: Flame },
];

export function MockInterview({ taskContext, caseId }: { taskContext?: TrainingTaskContext | null; caseId?: string }) {
  const t = useTranslations("mockInterview");
  const tErr = useTranslations("errors");
  const tDim = useTranslations("dimensions");
  const locale = useLocale();
  const isEnglish = locale.startsWith("en");
  const sessionStorageKey = caseId ? `${SESSION_STORAGE_KEY}:${caseId}` : SESSION_STORAGE_KEY;
  const draftSlot = caseId ? `case:${caseId}` : "standalone";
  const [input, setInput] = useState("");
  const currentInput = useRef("");
  const [restoring, setRestoring] = useState(true);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<InterviewMode>("technical");
  const [targetRole, setTargetRole] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [interviewType, setInterviewType] = useState<string>("technical");
  const [pressureMode, setPressureMode] = useState<PressureMode>("standard");
  const [companyName, setCompanyName] = useState("");
  const [companyStyleContext, setCompanyStyleContext] = useState("");
  const [companyDebrief, setCompanyDebrief] = useState<CompanyStyleDebrief | null>(null);
  const [session, setSession] = useState<{ id: string; mode: InterviewMode; targetRole: string; totalRounds: number; currentRound: number; status: string } | null>(null);
  const [rounds, setRounds] = useState<InterviewRoundRecord[]>([]);
  const [currentQuestion, setCurrentQuestion] = useState("");
  const [lastFeedback, setLastFeedback] = useState<Pick<InterviewRoundRecord, "score" | "feedback" | "improvementTip" | "followUpType" | "followUpReason"> | null>(null);
  const [finalResult, setFinalResult] = useState<InterviewReport | null>(null);
  const [liveDimensions, setLiveDimensions] = useState<ScoreDimensions | null>(null);
    const [apiError, setApiError] = useState<string | null>(null);

  const updateInput = (value: string) => {
    currentInput.current = value;
    setInput(value);
    if (session) {
      const { id: sessionId, currentRound: round } = session;
      void saveDesktopDraft({ mockInterviews: { [draftSlot]: { sessionId, answer: value, round } } });
    }
  };
  const voiceInput = useVoiceInput({
    onResult: (text) => { if (!loading) updateInput((currentInput.current + text).slice(0, 20_000)); },
    onError: (err) => {
      if (err === "not-allowed") toast.error(t("micDenied"));
      else toast.error(t("voiceError"));
    },
  });

  const voiceOutput = useVoiceOutput();

  const storedAnalyses = useSyncExternalStore(
    (cb) => subscribeToStorage("mianjingbao_analyses", cb),
    getAnalysesSnapshot,
    () => SERVER_ANALYSES
  );

  const latestWeaknesses = useMemo(() => !caseId && storedAnalyses.length > 0 ? storedAnalyses[0].weaknesses.slice(0, 3) : [] as string[], [caseId, storedAnalyses]);
  const topDrillTopics = useMemo(() => !caseId && storedAnalyses.length > 0 && storedAnalyses[0].drillPlan
    ? storedAnalyses[0].drillPlan!.map((d) => d.targetWeakness).slice(0, 3)
    : [] as string[], [caseId, storedAnalyses]);
  const taskContextText = useMemo(() => buildTrainingTaskContextText(taskContext || null), [taskContext]);
  const taskWeakAreas = useMemo(() => {
    if (!taskContext) return [] as string[];
    return Array.from(new Set([taskContext.targetWeakness, taskContext.weaknessDimension, taskContext.title].filter(Boolean)));
  }, [taskContext]);

  const latestGapReport = useMemo(() => {
    if (caseId) return null;
    const reports = getRoleGapReports();
    return reports.length > 0 ? reports[0] : null;
  }, [caseId]);

  const latestWeakReport = useMemo(() => {
    if (caseId) return null;
    const reports = getWeakPointReports();
    return reports.length > 0 ? reports[0] : null;
  }, [caseId]);

  const combinedWeakAreas = useMemo(() => {
    return Array.from(new Set([...taskWeakAreas, ...latestWeaknesses, ...topDrillTopics].filter(Boolean)));
  }, [taskWeakAreas, latestWeaknesses, topDrillTopics]);

  // 恢复未完成会话（刷新/离开/桌面端口变化后回到工作台）
  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      const drafts = await loadDesktopDrafts();
      if (cancelled) return;
      const draft = drafts?.mockInterviews?.[draftSlot];
      const legacy = !draft && drafts?.mockInterview && (drafts.mockInterview.caseId || "") === (caseId || "")
        ? drafts.mockInterview
        : null;
      try {
        const cached = window.localStorage.getItem(sessionStorageKey);
        const sessionId = draft?.sessionId ?? legacy?.sessionId ?? (cached ? (JSON.parse(cached) as { id?: string }).id : undefined);
        if (!sessionId) return;
        await fetch(`/api/interview-sessions/${encodeURIComponent(sessionId)}`, { credentials: "include", cache: "no-store" })
          .then((r) => r.json())
          .then((res) => {
            if (cancelled || !res?.success || !res?.data) return;
            const data = res.data;
            if (data.status === "completed" || (caseId && data.caseId !== caseId)) {
              window.localStorage.removeItem(sessionStorageKey);
              void saveDesktopDraft({ mockInterviews: { [draftSlot]: null }, ...(legacy ? { mockInterview: null } : {}) });
              return;
            }
            window.localStorage.setItem(sessionStorageKey, JSON.stringify({ id: data.id }));
            if (!draft) {
              void saveDesktopDraft({ mockInterviews: { [draftSlot]: { sessionId: data.id } }, ...(legacy ? { mockInterview: null } : {}) });
            }
            const answeredRounds = (data.rounds || []).filter((r: InterviewRoundRecord) => r.answer);
            setSession({ id: data.id, mode: data.mode as InterviewMode, targetRole: data.targetRole || "", totalRounds: data.totalRounds, currentRound: data.currentRound, status: data.status });
            setRounds(answeredRounds);
            setMode(data.mode as InterviewMode);
            if (data.targetRole) setTargetRole(data.targetRole);
            const lastAnswered = answeredRounds[answeredRounds.length - 1];
            if (lastAnswered) {
              setLastFeedback({ score: lastAnswered.score, feedback: lastAnswered.feedback, improvementTip: lastAnswered.improvementTip, followUpType: lastAnswered.followUpType, followUpReason: lastAnswered.followUpReason });
            }
            const pendingRound = (data.rounds || []).find((r: InterviewRoundRecord) => !r.answer);
            if (pendingRound) {
              setCurrentQuestion(pendingRound.question);
              if (draft?.round === data.currentRound && typeof draft?.answer === "string") {
                currentInput.current = draft.answer;
                setInput(draft.answer);
              }
            }
          })
          .catch(() => {});
      } catch {}
    };
    void restore().finally(() => { if (!cancelled) setRestoring(false); });
    return () => { cancelled = true; };
  }, [caseId, draftSlot, sessionStorageKey]);

  const startInterview = async () => {
    setLoading(true);
    setApiError(null);
    setLastFeedback(null);
    setFinalResult(null);
    setLiveDimensions(null);
    try {
      const gapContext = latestGapReport ? `${t("gapLabel")}${latestGapReport.top3SkillsToBuild.join(isEnglish ? ", " : "、")}${isEnglish ? ". " : "。"}${t("likelyFailLabel")}${latestGapReport.mostLikelyFailPoint}` : "";
      const weakContext = latestWeakReport ? `${t("highFreqFailLabel")}${latestWeakReport.top3WeakPoints.join(isEnglish ? ", " : "、")}${isEnglish ? ". " : "。"}${t("suggestedFollowUpLabel")}${latestWeakReport.bestFollowUpQuestions.slice(0, 2).join(isEnglish ? ", " : "、")}` : "";
      const combinedWeakContext = [taskContextText, weakContext].filter(Boolean).join("\n");

      const res = await fetch("/api/interview-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          mode,
          caseId,
          targetRole: targetRole.trim() || undefined,
          pressureMode: mode === "pressure" ? "pressure" : pressureMode,
          interviewType: mode === "hr" ? "behavioral" : interviewType,
          companyStyle: companyStyleContext || (companyName ? t("simCompanyInterview", { company: companyName }) : ""),
          locale,
          weakAreas: combinedWeakAreas,
          gapContext,
          weakContext: combinedWeakContext,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setApiError(formatApiError(data.error, t));
        return;
      }
      const payload = data.data;
      const newSession = { id: payload.session.id, mode: payload.session.mode as InterviewMode, targetRole: payload.session.targetRole || "", totalRounds: payload.session.totalRounds, currentRound: 0, status: payload.session.status };
      setSession(newSession);
      setRounds([]);
      setCurrentQuestion(payload.firstQuestion);
      window.localStorage.setItem(sessionStorageKey, JSON.stringify({ id: newSession.id }));
      void saveDesktopDraft({ mockInterviews: { [draftSlot]: { sessionId: newSession.id } } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : tErr("networkError");
      setApiError(msg);
    } finally {
      setLoading(false);
    }
  };

  const applyReport = useCallback((report: InterviewReport) => {
    setFinalResult(report);
    currentInput.current = "";
    setInput("");
    if (report.dimensions) setLiveDimensions(report.dimensions);
    savePMFSignal({ ts: new Date().getTime(), type: "retention", detail: "completed_mock_interview" });
    unlockMockAchievement();
    window.localStorage.removeItem(sessionStorageKey);
  }, [sessionStorageKey]);

  const sendAnswer = useCallback(async (answer: string) => {
    if (!answer.trim() || !session || loading) return;
    if (answer.trim().length < 10) {
      toast.error(t("answerMinLength"));
      return;
    }
    const settleDraft = captureDraftEntry("mockInterviews", draftSlot);
    setLoading(true);
    setApiError(null);
    try {
      const res = await fetch(`/api/interview-sessions/${session.id}/rounds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          answer,
          locale,
          weakAreas: combinedWeakAreas,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setApiError(formatApiError(data.error, t));
        return;
      }
      const payload = data.data;
      currentInput.current = "";
      setInput("");
      setRounds((prev) => [...prev, payload.round]);
      setLastFeedback({ score: payload.round.score, feedback: payload.round.feedback, improvementTip: payload.round.improvementTip, followUpType: payload.round.followUpType, followUpReason: payload.round.followUpReason });
      if (payload.finished && payload.report) {
        applyReport(payload.report as InterviewReport);
        settleDraft(null);
      } else if (payload.nextQuestion) {
        setCurrentQuestion(payload.nextQuestion);
        setSession((prev) => prev ? { ...prev, currentRound: prev.currentRound + 1 } : prev);
        settleDraft({ sessionId: session.id });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : tErr("networkError");
      setApiError(msg);
    } finally {
      setLoading(false);
    }
  }, [session, loading, locale, combinedWeakAreas, t, tErr, applyReport, draftSlot]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendAnswer(input);
  };

  const handleEndEarly = async () => {
    if (!session) return;
    const settleDraft = captureDraftEntry("mockInterviews", draftSlot);
    if (!window.confirm(t("endInterviewConfirm"))) return;
    setLoading(true);
    setApiError(null);
    try {
      const res = await fetch(`/api/interview-sessions/${session.id}/finish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ locale }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setApiError(formatApiError(data.error, t));
        return;
      }
      applyReport(data.data.report);
      settleDraft(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : tErr("networkError");
      setApiError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleRestart = () => {
    setSession(null);
    currentInput.current = "";
    setInput("");
    setRounds([]);
    setCurrentQuestion("");
    setLastFeedback(null);
    setFinalResult(null);
    setLiveDimensions(null);
    setCompanyName("");
    setCompanyStyleContext("");
    setCompanyDebrief(null);
    setApiError(null);
    window.localStorage.removeItem(sessionStorageKey);
    void saveDesktopDraft({ mockInterviews: { [draftSlot]: null } });
    track("click_mock_interview");
  };

  const dimensionEntries: { key: keyof ScoreDimensions; label: string }[] = [
    { key: "logic", label: tDim("logic") },
    { key: "expression", label: tDim("expression") },
    { key: "professionalism", label: tDim("professionalism") },
    { key: "structure", label: tDim("structure") },
    { key: "depth", label: tDim("depth") },
  ];

  // ---- 配置阶段：模式选择 + 岗位 + 高级配置 ----
  if (restoring) {
    return <div className="flex min-h-[300px] items-center justify-center" role="status"><Loader2 className="size-5 animate-spin" /></div>;
  }
  if (!session) {
    return (
      <div className={styles.setup}>
        <div className={styles.setupFields}>
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-2 block">{t("modeLabel")}</label>
            <div className={styles.modeList} role="group" aria-label={t("modeLabel")}>
              {MODE_META.map(({ key }) => {
                const selected = mode === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setMode(key)}
                    className={styles.modeOption}
                    aria-pressed={selected}
                  >
                    {selected ? <CircleDot size={15} /> : <Circle size={15} className="text-muted-foreground" />}
                    <span className={styles.modeName}>{t(`mode${key.charAt(0).toUpperCase()}${key.slice(1)}`)}</span>
                    <span className={styles.modeDescription}>{t(`mode${key.charAt(0).toUpperCase()}${key.slice(1)}Desc`)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label htmlFor="interview-target-role" className="text-xs font-medium text-muted-foreground mb-1.5 block">{t("targetRole")}</label>
            <input
              id="interview-target-role"
              type="text"
              value={targetRole}
              onChange={(e) => setTargetRole(e.target.value)}
              placeholder={t("targetRolePlaceholder")}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-[13px]"
            />
            {latestGapReport && (
              <p className="text-[10px] text-muted-foreground mt-1.5 flex items-center gap-1">
                <Target className="w-3 h-3" />
                {t("gapHint")}：{latestGapReport.mostLikelyFailPoint}
              </p>
            )}
          </div>

          <div className={styles.advanced}>
            <button
              type="button"
              className={styles.advancedToggle}
              onClick={() => setShowAdvanced(!showAdvanced)}
              aria-expanded={showAdvanced}
            >
              <span className="flex items-center gap-1.5">
                <Settings2 className="w-3.5 h-3.5" />
                {t("advancedConfig")}
              </span>
              <ChevronRight className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? "rotate-90" : ""}`} />
            </button>
            {showAdvanced && (
              <div className={styles.advancedFields}>
                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  {t("interviewType")}
                  <InterviewTypeSelector value={interviewType as "first_round" | "technical" | "behavioral" | "case" | "final"} onChange={setInterviewType} />
                </label>
                <div>
                  <p className="mb-1 text-xs font-medium text-muted-foreground">{t("pressureMode")}</p>
                  <div className={styles.choices} role="group" aria-label={t("pressureMode")}>
                    {(["gentle", "standard", "pressure", "brutal"] as PressureMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={styles.choice}
                        aria-pressed={pressureMode === m}
                        onClick={() => setPressureMode(m)}
                      >
                        {t(`pressure_${m}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label htmlFor="interview-company-name" className="text-xs font-medium text-muted-foreground mb-1 block">{t("companyName")}</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="interview-company-name"
                      type="text"
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      placeholder={t("companyNamePlaceholder")}
                      className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-2 text-[13px]"
                    />
                    {companyName && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-9"
                        onClick={async () => {
                          try {
                            const profile = getCompanyProfileByName(companyName);
                            if (profile) {
                              const ctx = `公司：${profile.companyName}，风格：${profile.styleType}，重点：${profile.focusPoints.slice(0, 3).join("、")}，偏好：${profile.preferredAnswerStyle}`;
                              setCompanyStyleContext(ctx);
                              toast.success(t("companyStyleLoaded"));
                            } else {
                              toast.info(t("companyStyleNotFound"));
                            }
                          } catch {
                            toast.error(t("companyStyleError"));
                          }
                        }}
                      >
                        <Building2 className="w-3 h-3" />
                        {t("loadStyle")}
                      </Button>
                    )}
                  </div>
                </div>
                </div>
            )}
          </div>

          <div className={styles.startAction}>
          <Button onClick={startInterview} disabled={loading} className="gap-2">
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ClipboardCheck className="w-4 h-4" />}
            {loading ? t("preparing") : t("start")}
          </Button>
          </div>

          {apiError && <AIFallback error={apiError} onRetry={() => { setApiError(null); void startInterview(); }} />}
        </div>

      </div>
    );
  }

  // ---- 面试报告 ----
  if (finalResult) {
    return (
      <div className={styles.report}>
        <header className={styles.reportHeading}>
          <div>
            <h2>{t("reportTitle")}</h2>
            <p className={styles.reportSummary}>{finalResult.summary}</p>
            {finalResult.trainingCreatedCount > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">已生成 {finalResult.trainingCreatedCount} 项针对性训练任务</p>
            )}
          </div>
          <div className={styles.score}>
            <span>{t("totalScore")}</span>
            <strong>{finalResult.overallScore}</strong>
            <span>/ 100</span>
          </div>
        </header>

        {liveDimensions && (
          <div className={styles.reportSection}>
            <div className="flex items-center gap-2 mb-1">
              <BarChart3 className="w-4 h-4 text-foreground" />
              <span className="text-sm font-medium">{t("dimensionScores")}</span>
            </div>
            {dimensionEntries.map(({ key, label }) => (
              <DimensionBar key={key} label={label} value={liveDimensions[key]} />
            ))}
          </div>
        )}

        {finalResult.strengths.length > 0 && (
          <div className={styles.reportSection}>
            <h3 className="text-sm font-medium mb-2 text-foreground">{t("strengths")}</h3>
            <ul className="space-y-1">
              {finalResult.strengths.map((s, i) => (
                <li key={i} className="text-xs text-muted-foreground flex items-start gap-1.5">
                  <span className="text-foreground mt-0.5">+</span>
                  <span>{s}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {finalResult.weaknesses.length > 0 && (
          <div className={styles.reportSection}>
            <h3 className="text-sm font-medium mb-2 text-foreground">{t("weaknesses")}</h3>
            <ul className="space-y-1">
              {finalResult.weaknesses.map((w, i) => (
                <li key={i} className="text-xs text-muted-foreground flex items-start gap-1.5">
                  <span className="text-foreground mt-0.5">-</span>
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {finalResult.suggestions.length > 0 && (
          <div className={styles.reportSection}>
            <h3 className="text-sm font-medium mb-2 text-foreground">{t("suggestions")}</h3>
            <ul className="space-y-1">
              {finalResult.suggestions.map((s, i) => (
                <li key={i} className="text-xs text-muted-foreground flex items-start gap-1.5">
                  <ChevronRight className="w-3 h-3 text-foreground mt-0.5 flex-shrink-0" />
                  <span>{s}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {finalResult.drillPlan && finalResult.drillPlan.length > 0 && (
          <div className={styles.reportSection}>
            <div className="flex items-center gap-2 mb-2">
              <BookOpen className="w-4 h-4 text-foreground" />
              <h3 className="text-sm font-medium">{t("trainingPlan")}</h3>
            </div>
            <div className="space-y-2">
              {finalResult.drillPlan.slice(0, 3).map((d, i) => (
                <div key={i} className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="shrink-0 tabular-nums">{i + 1}.</span>
                  <span className="min-w-0 break-words">{d.title}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {finalResult.pressurePerformance && (
          <div className={styles.reportSection}>
            <div className="flex items-center gap-2 mb-2">
              <Gauge className="w-4 h-4 text-[color:var(--warning)]" />
              <h3 className="text-sm font-medium">{t("pressurePerformance")}</h3>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{t("pressureScore")}</span>
                <span className="text-sm font-bold">{finalResult.pressurePerformance.pressureScore}/100</span>
              </div>
              {(finalResult.pressurePerformance.brokePoints || []).map((bp, i) => (
                <div key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <span className="text-foreground mt-0.5">!</span>
                  <span>{bp}</span>
                </div>
              ))}
              {finalResult.pressurePerformance.recoveryAbility && (
                <p className="text-xs text-muted-foreground">{finalResult.pressurePerformance.recoveryAbility}</p>
              )}
            </div>
          </div>
        )}

        {finalResult.emotionFeedback && (
          <div className={styles.reportSection}>
            <div className="flex items-center gap-2 mb-2">
              <Activity className="w-4 h-4 text-foreground" />
              <h3 className="text-sm font-medium">{t("emotionFeedback")}</h3>
            </div>
            <div className="grid grid-cols-2 gap-3 mb-2">
              <div>
                <p className="text-xs text-muted-foreground">{t("confidenceLevel")}</p>
                <p className="text-lg font-bold">{finalResult.emotionFeedback.confidenceLevel}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("stabilityScore")}</p>
                <p className="text-lg font-bold">{finalResult.emotionFeedback.stabilityScore}</p>
              </div>
            </div>
            {finalResult.emotionFeedback.interviewerImpression && (
              <p className="text-xs text-muted-foreground italic">{finalResult.emotionFeedback.interviewerImpression}</p>
            )}
            {finalResult.emotionFeedback.confidenceAdvice && (
              <p className="text-xs text-foreground mt-1">{finalResult.emotionFeedback.confidenceAdvice}</p>
            )}
          </div>
        )}

        {finalResult.roast && (
          <div className={styles.reportSection}>
            <p className="text-sm font-medium text-foreground">&ldquo;{finalResult.roast}&rdquo;</p>
          </div>
        )}

        {companyName && finalResult && (
          <Button
            variant="outline"
            className="gap-2 rounded-md"
            onClick={async () => {
              try {
                const res = await fetch("/api/company-debrief", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    companyName,
                    styleType: companyStyleContext ? "custom" : "unknown",
                    interviewSummary: finalResult.summary,
                    score: finalResult.overallScore,
                    dimensions: finalResult.dimensions,
                  }),
                });
                const data = await res.json();
                if (data.result) {
                  setCompanyDebrief(data.result);
                }
              } catch {
                toast.error(t("debriefError"));
              }
            }}
          >
            <Building2 className="w-4 h-4" />
            {t("companyDebrief")}
          </Button>
        )}

        {companyDebrief && (
          <div className={styles.reportSection}>
            <div className="flex items-center gap-2 mb-3">
              <Building2 className="w-4 h-4 text-foreground" />
              <h3 className="text-sm font-medium">{t("companyDebriefTitle")}</h3>
              <span className="text-xs text-muted-foreground">{companyName}</span>
            </div>
            <div className="space-y-3">
              <div>
                <p className="text-xs font-medium text-foreground mb-1.5">{t("companyFocusPoints")}</p>
                {companyDebrief.companyFocusPoints.map((p: string, i: number) => (
                  <div key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground mb-1">
                    <span className="text-foreground mt-0.5">+</span>
                    <span>{p}</span>
                  </div>
                ))}
              </div>
              <div>
                <p className="text-xs font-medium text-foreground mb-1.5">{t("styleMismatchPoints")}</p>
                {companyDebrief.styleMismatchPoints.map((p: string, i: number) => (
                  <div key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground mb-1">
                    <span className="text-foreground mt-0.5">!</span>
                    <span>{p}</span>
                  </div>
                ))}
              </div>
              <div>
                <p className="text-xs font-medium text-foreground mb-1.5">{t("companySpecificReformAdvice")}</p>
                {companyDebrief.companySpecificReformAdvice.map((a: string, i: number) => (
                  <div key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground mb-1">
                    <span className="text-foreground mt-0.5">{i + 1}</span>
                    <span>{a}</span>
                  </div>
                ))}
              </div>
              <div className="border-t border-border pt-3">
                <p className="text-xs text-muted-foreground">{t("nextBestAction")}</p>
                <p className="text-sm font-medium text-foreground">{companyDebrief.nextBestAction}</p>
              </div>
            </div>
          </div>
        )}

        <div className={`workspace-controls ${styles.reportActions}`}>
          <Link href="/analysis" prefetch={false} className="workspace-text-link" onClick={() => track("view_history")}>
            {t("viewAnalysis")}
          </Link>
          <Link href="/training-center" prefetch={false} className="workspace-text-link" onClick={() => track("click_training")}>
            {t("startTraining")}
          </Link>
          <Link href={finalResult.reportId ? `/history?report=${encodeURIComponent(finalResult.reportId)}` : "/history"} prefetch={false} className="workspace-text-link">
            {finalResult.reportId ? t("openReport") : t("recordResult")}
          </Link>
          <Button onClick={handleRestart} className="gap-2 rounded-md">
            <RotateCcw className="w-4 h-4" />
            {t("restart")}
          </Button>
        </div>
      </div>
    );
  }

  // ---- 工作台：进行中 ----
  const modeMeta = MODE_META.find((m) => m.key === mode) || MODE_META[0];
  const answeredCount = rounds.length;
  const currentRoundNo = answeredCount + 1;

  return (
    <div className={styles.session}>
      {/* 左栏：会话信息 + 轮次进度 */}
      <aside className={styles.sessionSidebar}>
        <div className="sticky top-6 space-y-3">
          <div className={styles.sessionInfo}>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-medium">
                <modeMeta.icon className="w-3 h-3" />
                {t(`mode${mode.charAt(0).toUpperCase()}${mode.slice(1)}`)}
              </span>
              {mode === "pressure" && (
                <span className="text-[10px] text-red-500/80">{t("pressure_brutal")}</span>
              )}
            </div>
            {session?.targetRole && (
              <p className="text-xs font-medium mt-2.5 flex items-center gap-1.5">
                <Briefcase className="w-3.5 h-3.5 text-muted-foreground" />
                {session.targetRole}
              </p>
            )}
            <div className="flex items-center justify-between mt-2.5 text-[11px] text-muted-foreground">
              <span>{t("roundProgress", { current: Math.min(currentRoundNo, session?.totalRounds || 6), total: session?.totalRounds || 6 })}</span>
              <span>{answeredCount}/{session?.totalRounds || 6}</span>
            </div>
            <div className="mt-1.5 h-1.5 rounded-full bg-muted/30 overflow-hidden">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${Math.min(100, (answeredCount / (session?.totalRounds || 6)) * 100)}%` }}
              />
            </div>
          </div>

          <div className={styles.roundNavigation}>
            <p className="text-xs font-medium text-muted-foreground mb-2.5">{t("roundList")}</p>
            <div className="space-y-1">
              {Array.from({ length: session?.totalRounds || 6 }, (_, i) => {
                const r = rounds.find((rr) => rr.roundIndex === i);
                const isCurrent = i === currentRoundNo - 1;
                const answered = !!r;
                return (
                  <div key={i} aria-current={isCurrent ? "step" : undefined} className={`flex items-center gap-2 border-l-2 px-2 py-1.5 text-xs ${isCurrent ? "border-primary text-foreground" : "border-transparent text-muted-foreground"}`}>
                    {answered ? (
                      <CircleCheck className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                    ) : isCurrent ? (
                      <CircleDot className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                    ) : (
                      <Circle className="w-3.5 h-3.5 flex-shrink-0" />
                    )}
                    <span className="flex-1 truncate">{r?.question || (isCurrent && currentQuestion) || t("roundProgress", { current: i + 1, total: session?.totalRounds || 6 })}</span>
                    {answered && <span className="text-[10px] font-medium tabular-nums">{r.score}</span>}
                  </div>
                );
              })}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={handleEndEarly}
            disabled={loading || answeredCount === 0}
            className="w-full"
          >
            {t("endInterview")}
          </Button>
        </div>
      </aside>

      {/* 主区：当前问题 + 上轮反馈 + 回答 */}
      <div className={styles.sessionBody}>
        {apiError && (
          <AIFallback error={apiError} onRetry={() => { setApiError(null); if (!currentQuestion && !session) void startInterview(); }} />
        )}

        <div className={styles.sessionStatus}>
          <span className="text-xs text-muted-foreground">
            {(companyName || targetRole) && <span className="mr-2 text-foreground">{companyName || targetRole}</span>}
            {t("roundProgress", { current: Math.min(currentRoundNo, session?.totalRounds || 6), total: session?.totalRounds || 6 })}
          </span>
          <div className="hidden sm:flex items-center gap-2">
            {liveDimensions && (
              <div className="flex items-center gap-1.5">
                {dimensionEntries.map(({ key, label }) => (
                  <div key={key} className="flex items-center gap-1" title={`${label}: ${liveDimensions[key]}`}>
                    <div className="w-8 h-1 rounded-full bg-muted/30 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${Math.min(100, liveDimensions[key])}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-muted-foreground">{liveDimensions[key]}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 上轮反馈面板 */}
        {lastFeedback && (
          <div className={styles.lastFeedback}>
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-medium flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-primary" />
                {t("lastRoundFeedback")}
              </span>
              {lastFeedback.score > 0 && <span className="text-xs tabular-nums text-muted-foreground">{lastFeedback.score} / 100</span>}
            </div>
            {lastFeedback.feedback && (
              <p className="text-xs text-muted-foreground leading-relaxed">{lastFeedback.feedback}</p>
            )}
            {lastFeedback.followUpType && lastFeedback.followUpType !== "none" && (
              <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-xs font-medium">
                  {(() => { try { return t(`followup_${lastFeedback.followUpType}`); } catch { return lastFeedback.followUpType; } })()}
                </span>
                {lastFeedback.followUpReason && (
                  <span className="text-[10px] text-muted-foreground">{lastFeedback.followUpReason}</span>
                )}
              </div>
            )}
            {lastFeedback.improvementTip && (
              <div className="mt-3 border-l-2 border-border pl-3">
                <p className="text-[10px] font-medium text-primary mb-0.5">{t("improvementTip")}</p>
                <p className="text-xs text-foreground/80 leading-relaxed">{lastFeedback.improvementTip}</p>
              </div>
            )}
          </div>
        )}

        {/* 当前问题卡 */}
        <div className={styles.question}>
          <div className="flex items-start gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <h2 className="text-xs font-medium text-muted-foreground">{t("currentQuestion")}</h2>
                <button
                  type="button"
                  className="p-1 rounded-md hover:bg-muted/15 text-muted-foreground hover:text-primary transition-colors ml-auto"
                  onClick={() => voiceOutput.speak(currentQuestion)}
                  title={t("readAloud")}
                >
                  <Volume2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className={styles.questionText}>{currentQuestion || t("firstQuestionLoading")}</p>
            </div>
          </div>
        </div>

        {/* 回答输入 */}
        <form onSubmit={handleSubmit} className={styles.answerForm}>
          <div className="relative">
            <Textarea
              value={input}
              onChange={(e) => updateInput(e.target.value)}
              maxLength={20_000}
              placeholder={voiceInput.status === "recording" ? t("listening") : t("inputPlaceholder")}
              aria-label={t("yourAnswer")}
              className={voiceInput.status === "recording" ? "ring-2 ring-destructive/50" : undefined}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              disabled={loading}
            />
            <div className="absolute right-1.5 bottom-1.5 flex items-center gap-0.5">
              {voiceInput.status === "recording" && (
                <span className="text-[10px] font-mono text-red-500 mr-1">
                  {Math.floor(voiceInput.duration / 60)}:{(voiceInput.duration % 60).toString().padStart(2, "0")}
                </span>
              )}
              <button
                type="button"
                className={`p-1.5 rounded-lg transition-colors ${
                  voiceInput.status === "recording"
                    ? "bg-red-500 text-white animate-pulse"
                    : "text-muted-foreground hover:text-primary hover:bg-muted/15"
                }`}
                onClick={() => {
                  if (voiceInput.status === "recording") {
                    voiceInput.stop();
                  } else {
                    voiceInput.start();
                  }
                }}
                title={voiceInput.status === "recording" ? t("stopRecording") : t("voiceInput")}
              >
                {voiceInput.status === "recording" ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
            </div>
            {voiceInput.status === "recording" && voiceInput.interimText && (
              <div className="absolute bottom-full right-0 mb-2 max-w-[200px] p-2 rounded-lg bg-foreground text-background text-xs z-10">
                {voiceInput.interimText}
              </div>
            )}
          </div>
          <div className="workspace-controls mt-3">
            <Button
              type="button"
              variant="outline"
              onClick={handleEndEarly}
              disabled={loading || answeredCount === 0}
              className={styles.mobileEnd}
            >
              {t("endInterview")}
            </Button>
            <Button
              type="submit"
              disabled={loading || !input.trim()}
              className="gap-2"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              {loading ? t("thinking") : t("submitAnswer")}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
