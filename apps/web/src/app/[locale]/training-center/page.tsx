"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { SectionHeader } from "@/components/ui/glass-card";
import styles from "@/components/training/training-workspace.module.css";
import { Button } from "@/components/ui/button";
import { CoachFeedbackCard } from "@/components/training/coach-feedback-card";
import { MissionPlanCard } from "@/components/dashboard/mission-plan-card";
import { Header } from "@/components/layout/header";
import { formatTrainingLabel } from "@/lib/training-labels";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { Link, useRouter } from "@/i18n/navigation";
import { trackPageView, trackPageLeave, track } from "@/lib/tracker";
import { getTaskProgress as getLocalTaskProgress, getStreakDays as getLocalStreakDays, recordDailyCheckin, getRetentionEvents as getLocalRetentionEvents } from "@/lib/retention";
import { getAnalyses as getLocalAnalyses, getDrillResults as getLocalDrillResults } from "@/lib/storage";
import { getCachedSegment, getSegmentGuidance } from "@/lib/user-segment";
import { computeUserProfile } from "@/lib/user-profile";
import { getRoleGapReports, getWeakPointReports, getStarStories } from "@/lib/a-level";
import { Target, CheckCircle2, Circle, ArrowRight, Zap, TrendingUp, Brain, Mic, AlertTriangle, BookOpen, Play, History, Sparkles } from "lucide-react";
import { Building2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { getCompanySessions } from "@/lib/company-style";
import { getAttributionIcon, getAttributionLabel } from "@/lib/agents";
import { answerStateReducer, getTrainingScoreQuestion, INITIAL_ANSWER_STATE, submitTrainingScore, type AnswerState, type TrainingScoreRetry } from "@/lib/training-answer-state";
import { captureDraftEntry, loadDesktopDrafts, saveDesktopDraft } from "@/lib/desktop-drafts-client";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import type { StoredAnalysis, TaskProgress } from "@/lib/types";

type LegacyTask = { id: string; title: string; desc: string; href: string; done: boolean };

interface ServerTrainingTask {
  id: string;
  title: string;
  sourceType: string;
  sourceId: string;
  weaknessDimension: string;
  targetWeakness?: string;
  taskType: string;
  difficulty: string;
  priority?: string;
  description: string;
  status?: string;
  createdAt: string;
  skillKey?: string;
  questionKind?: string;
  questionText?: string;
  sourceObservationId?: string;
  rubricKey?: string;
  rubricVersion?: string;
  parentTaskId?: string;
}

interface SkillPracticeTaskInfo {
  id: string;
  title: string;
  status: string;
  questionKind: string;
  questionText: string;
  difficulty: string;
  caseId: string;
  sourceObservationId: string;
  rubricKey: string;
  rubricVersion: string;
}

interface SkillPracticeState {
  status: "unverified" | "waiting_transfer" | "verified";
  nextTask: SkillPracticeTaskInfo | null;
  nextReason: string;
  nextReasonKey?: string;
  nextReasonValues?: Record<string, string | number>;
  recommendation?: "need_evidence" | "practice_original" | "verify_transfer" | "practice_again" | "reduce_priority";
  evidenceBasis?: Array<{ attemptId: string; score: number; used: boolean; reason: string; reasonKey: string; reasonValues: Record<string, string | number>; questionKind: string; attemptKind: string | null }>;
  independentSupport: number;
  observations: Array<{ attemptId: string; taskId: string; attemptKind?: string | null; answerExcerpt: string | null; evidence: string; score: number; memoryStatus: string }>;
  sourceObservation?: { attemptId: string; evidence: string } | null;
  transferComparison: { delta: number } | null;
}

interface WeaknessTrendItem {
  current: number;
  previous: number;
  trend: string;
}

interface TrainingCenterData {
  source: "server" | "fallback";
  analyses: StoredAnalysis[];
  analysisCount?: number;
  avgScore?: number;
  drillCount: number;
  weeklyCompleted: number;
  taskProgress: TaskProgress;
  streakDays: number;
  activeDaysCount: number;
  taskStates: {
    analyze: boolean;
    mockInterview: boolean;
    sprint: boolean;
    outcome: boolean;
  };
  pendingTrainingTasks: ServerTrainingTask[];
  completedTrainingTasks: Array<{ id: string; title: string; sourceType: string; taskType: string; priority?: string; completedAt: string; postScore?: number; questionText?: string; feedback?: string; nextAction?: string }>;
  skippedTrainingTasks?: Array<{ id: string; title: string; sourceType: string; taskType: string; feedback?: string }>;
  todayTasks?: ServerTrainingTask[];
  nextRecommendedTask: ServerTrainingTask | null;
  weaknessTrend: Record<string, WeaknessTrendItem>;
}

const TASK_TYPE_HREF_MAP: Record<string, string> = {
  project_deep_dive: "/mock-interview",
  star_rewrite: "/mock-interview",
  pressure_mock: "/mock-interview",
  motivation_answer: "/mock-interview",
  technical_explain: "/mock-interview",
  risk_fix: "/mock-interview",
  next_round_preparation: "/mock-interview",
};

const TASK_TYPE_LABEL_MAP: Record<string, string> = {
  project_deep_dive: "taskType.project_deep_dive",
  star_rewrite: "taskType.star_rewrite",
  pressure_mock: "taskType.pressure_mock",
  motivation_answer: "taskType.motivation_answer",
  technical_explain: "taskType.technical_explain",
  risk_fix: "taskType.risk_fix",
  next_round_preparation: "taskType.next_round_preparation",
};

const SOURCE_TYPE_LABEL_MAP: Record<string, string> = {
  skill_practice: "sourceType.skill_practice",
  analysis: "sourceType.analysis",
  role_task: "sourceType.role_task",
  mock_interview: "sourceType.mock_interview",
  sprint: "sourceType.sprint",
  interview_outcome: "sourceType.interview_outcome",
  failure_debrief: "sourceType.failure_debrief",
};

const PRIORITY_LABEL_MAP: Record<string, string> = {
  high: "priority.high",
  medium: "priority.medium",
  low: "priority.low",
};

const STATUS_LABEL_MAP: Record<string, string> = {
  pending: "status.pending",
  doing: "status.doing",
  completed: "status.completed",
  skipped: "status.skipped",
};

interface TrainingTaskStartContext {
  targetRoute?: string;
  targetQuery?: Record<string, string>;
}

function buildLegacyTasks(taskStates: TrainingCenterData["taskStates"]): LegacyTask[] {
  return [
    { id: "task_analyze", title: "legacyTask.analyze", desc: "legacyTask.analyzeDesc", href: "/analysis", done: taskStates.analyze },
    { id: "task_mock", title: "legacyTask.mock", desc: "legacyTask.mockDesc", href: "/mock-interview", done: taskStates.mockInterview },
    { id: "task_sprint", title: "legacyTask.answer", desc: "legacyTask.answerDesc", href: "/training-center", done: taskStates.sprint },
    { id: "task_outcome", title: "legacyTask.debrief", desc: "legacyTask.debriefDesc", href: "/history", done: taskStates.outcome },
  ];
}

/** Hydration 安全：SSR 与客户端首次 render 一致的纯空数据，本地数据挂载后由 buildFallbackData 回填 */
const EMPTY_TRAINING_DATA: TrainingCenterData = {
  source: "fallback",
  analyses: [],
  drillCount: 0,
  weeklyCompleted: 0,
  taskProgress: { date: "", tasksCompleted: 0, tasksTotal: 4, streakDays: 0, activeDaysCount: 0, lastActiveAt: "" },
  streakDays: 0,
  activeDaysCount: 0,
  taskStates: { analyze: false, mockInterview: false, sprint: false, outcome: false },
  pendingTrainingTasks: [],
  completedTrainingTasks: [],
  nextRecommendedTask: null,
  weaknessTrend: {},
};

function buildFallbackData(): TrainingCenterData {
  const analyses = getLocalAnalyses();
  const drillResults = getLocalDrillResults();
  const taskProgress = getLocalTaskProgress();
  const events = getLocalRetentionEvents();
  const now = Date.now();
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const taskStates = {
    analyze: taskProgress.tasksCompleted >= 1,
    mockInterview: taskProgress.tasksCompleted >= 2,
    sprint: taskProgress.tasksCompleted >= 3,
    outcome: taskProgress.tasksCompleted >= 4,
  };

  return {
    source: "fallback",
    analyses,
    drillCount: drillResults.length,
    weeklyCompleted: events.filter((e: { type: string; ts: number }) => e.type === "task_complete" && e.ts > weekAgo).length,
    taskProgress: { ...taskProgress, tasksTotal: 4 },
    streakDays: getLocalStreakDays(),
    activeDaysCount: 0,
    taskStates,
    pendingTrainingTasks: [],
    completedTrainingTasks: [],
    nextRecommendedTask: null,
    weaknessTrend: {},
  };
}

function normalizeTrainingCenterData(value: unknown): TrainingCenterData | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (!Array.isArray(data.analyses) || !data.taskProgress || !data.taskStates) return null;
  return {
    source: "server",
    analyses: data.analyses as StoredAnalysis[],
    analysisCount: data.dbCounts && typeof data.dbCounts === "object"
      ? Number((data.dbCounts as Record<string, unknown>).analyses) || 0
      : data.analyses.length,
    avgScore: typeof data.avgScore === "number" ? data.avgScore : undefined,
    drillCount: Number(data.drillCount) || 0,
    weeklyCompleted: Number(data.weeklyCompleted) || 0,
    taskProgress: data.taskProgress as TaskProgress,
    streakDays: Number(data.streakDays) || 0,
    activeDaysCount: Number(data.activeDaysCount) || 0,
    taskStates: data.taskStates as TrainingCenterData["taskStates"],
    pendingTrainingTasks: Array.isArray(data.pendingTrainingTasks) ? (data.pendingTrainingTasks as ServerTrainingTask[]) : [],
    completedTrainingTasks: Array.isArray(data.completedTrainingTasks) ? (data.completedTrainingTasks as TrainingCenterData["completedTrainingTasks"]) : [],
    skippedTrainingTasks: Array.isArray(data.skippedTrainingTasks) ? (data.skippedTrainingTasks as TrainingCenterData["skippedTrainingTasks"]) : [],
    todayTasks: Array.isArray(data.todayTasks) ? (data.todayTasks as ServerTrainingTask[]) : undefined,
    nextRecommendedTask: (data.nextRecommendedTask && typeof data.nextRecommendedTask === "object") ? data.nextRecommendedTask as ServerTrainingTask : null,
    weaknessTrend: (data.weaknessTrend && typeof data.weaknessTrend === "object") ? data.weaknessTrend as Record<string, WeaknessTrendItem> : {},
  };
}

export default function TrainingCenterPage() {
  const searchParams = useSearchParams();
  const caseId = searchParams.get("caseId")?.trim() ?? null;
  const taskId = searchParams.get("taskId")?.trim() || null;
  return (
    <TrainingCenter
      key={JSON.stringify([caseId, taskId])}
      caseId={caseId}
      taskId={taskId}
      retryHistoryRecordId={searchParams.get("retryTrainingHistoryId") || ""}
    />
  );
}

function TrainingCenter({ caseId, taskId, retryHistoryRecordId }: { caseId: string | null; taskId: string | null; retryHistoryRecordId: string }) {
  const router = useRouter();
  const caseScoped = caseId !== null;
  const caseQuery = caseScoped ? `?caseId=${encodeURIComponent(caseId)}` : "";
  const profileUrl = `/api/growth-profile${caseQuery}`;
  const mockInterviewHref = `/mock-interview${caseQuery}`;
  const t = useTranslations("trainingCenter");
  const tCommon = useTranslations("common");
  const tAgents = useTranslations("agents");
  const [trainingData, setTrainingData] = useState<TrainingCenterData>(EMPTY_TRAINING_DATA);
  const profileRequestRef = useRef<AbortController | null>(null);
  const [skillPractice, setSkillPractice] = useState<SkillPracticeState | null>(null);
  const skillPracticeUrl = `/api/training-skills${caseQuery}`;

  const refreshSkillPractice = useCallback(async () => {
    try {
      const res = await fetch(skillPracticeUrl, { credentials: "include", cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json?.data) setSkillPractice(json.data as SkillPracticeState);
    } catch {
      // 技能状态读取失败时保留既有推荐。
    }
  }, [skillPracticeUrl]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void refreshSkillPractice();
    });
    return () => { cancelled = true; };
  }, [refreshSkillPractice]);
  const [latestGapReport, setLatestGapReport] = useState<{ gapScore: number; top3SkillsToBuild: string[]; mostLikelyFailPoint: string } | null>(null);
  const [latestWeakReport, setLatestWeakReport] = useState<{ top3WeakPoints: string[] } | null>(null);
  const [latestStarStories, _setLatestStarStories] = useState<{ type: string; memorizableVersion: string }[] | null>(null);
  const [companySessions, _setCompanySessions] = useState<{ companyName: string; styleType: string; score: number }[]>([]);

  // Hydration 安全：本地报告数据在挂载后异步加载（SSR/首次 render 均为空/默认）
  useEffect(() => {
    if (caseScoped) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setTrainingData((prev) => {
        // 保留服务端已 fetch 的 server 数据，仅在本地方案优于空默认时回填
        if (prev.source === "server") return prev;
        return buildFallbackData();
      });
      const gapReports = getRoleGapReports();
      if (gapReports.length > 0) setLatestGapReport(gapReports[0]);
      const weakReports = getWeakPointReports();
      if (weakReports.length > 0) setLatestWeakReport(weakReports[0]);
      const stories = getStarStories();
      if (stories.length > 0) _setLatestStarStories(stories[0].stories);
      _setCompanySessions(getCompanySessions());
    });
    return () => { cancelled = true; };
  }, [caseScoped]);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [completionReportId, setCompletionReportId] = useState<string | null>(null);
  const [selfAssessmentTask, setSelfAssessmentTask] = useState<{ id: string; title: string } | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(taskId);
  const [directTask, setDirectTask] = useState<ServerTrainingTask | null>(null);
  const [selfAssessment, setSelfAssessment] = useState({
    completionLevel: "3",
    difficultyFelt: "medium",
    evidence: "",
    selfScore: "70",
    nextAction: "",
  });
  const [retryLoading, setRetryLoading] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [retrySuccess, setRetrySuccess] = useState(false);

  useEffect(() => {
    trackPageView("training_center");
    track("training_center_visit");
    recordDailyCheckin();
    return () => { trackPageLeave("training_center"); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (document.visibilityState === "hidden" || profileRequestRef.current) return;
      const controller = new AbortController();
      profileRequestRef.current = controller;
      try {
        const res = await fetch(profileUrl, { credentials: "include", cache: "no-store", signal: controller.signal });
        const json = await res.json();
        if (!cancelled && !controller.signal.aborted && res.ok && json?.success && json?.data) {
          const d = json.data;
          const next = normalizeTrainingCenterData(d);
          if (next) {
            setTrainingData(next);
            if (!caseScoped && d.topLossReasons && d.topLossReasons.length > 0) {
              setLatestWeakReport({ top3WeakPoints: d.topLossReasons.slice(0, 3) });
            }
            if (!caseScoped && d.analyses?.length > 0 && d.weakDimensions && d.weakDimensions.length > 0) {
              setLatestGapReport({
                gapScore: d.avgDimensions ? Math.round(Object.values(d.avgDimensions as Record<string, number>).reduce((a: number, b: number) => a + b, 0) / 5) : 0,
                top3SkillsToBuild: d.weakDimensions.slice(0, 3),
                mostLikelyFailPoint: d.topLossReasons?.[0] || "",
              });
            } else if (!caseScoped) {
              setLatestGapReport(null);
            }
            return;
          }
        }
      } catch {} finally {
        if (profileRequestRef.current === controller) profileRequestRef.current = null;
      }
      if (!cancelled && !controller.signal.aborted && !caseScoped) {
        setTrainingData((previous) => previous.source === "server" ? previous : buildFallbackData());
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      profileRequestRef.current?.abort();
      profileRequestRef.current = null;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [caseScoped, profileUrl]);

  const analyses = trainingData.analyses;
  const drillCount = trainingData.drillCount;
  const taskProgress = trainingData.taskProgress;
  const streakDays = trainingData.streakDays;
  const _weeklyCompleted = trainingData.weeklyCompleted;

  const hasServerTasks = trainingData.pendingTrainingTasks.length > 0 || trainingData.completedTrainingTasks.length > 0;
  const taskAlreadyLoaded = trainingData.pendingTrainingTasks.some((task) => task.id === selectedTaskId);

  useEffect(() => {
    if (!selectedTaskId || taskAlreadyLoaded || caseId === "") return;
    const controller = new AbortController();
    void fetch(`/api/training-tasks?id=${encodeURIComponent(selectedTaskId)}`, {
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const json = await response.json();
        const task = json?.data;
        if (!controller.signal.aborted && json?.success && task?.id === selectedTaskId &&
          (caseId === null || task.caseId === caseId) && (task.status === "pending" || task.status === "doing")) {
          setDirectTask(task as ServerTrainingTask);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [caseId, selectedTaskId, taskAlreadyLoaded]);

  const displayTasks = useMemo(() => {
    const pending = trainingData.pendingTrainingTasks;
    const pinnedTask = pending.find((task) => task.id === selectedTaskId) ??
      (directTask?.id === selectedTaskId ? directTask : null);
    const firstTasks = pending.slice(0, 6);
    if (pinnedTask && !firstTasks.some((task) => task.id === pinnedTask.id)) {
      firstTasks.splice(5, 1, pinnedTask);
    }
    if (caseScoped || hasServerTasks || pinnedTask) {
      return firstTasks.map((task) => ({
        id: task.id,
        title: task.title,
        desc: task.description || (TASK_TYPE_LABEL_MAP[task.taskType] ? tCommon(TASK_TYPE_LABEL_MAP[task.taskType]) : task.sourceType),
        href: TASK_TYPE_HREF_MAP[task.taskType] || "/analysis",
        done: false,
        taskType: task.taskType,
        difficulty: task.difficulty,
        priority: task.priority || "medium",
        status: task.status || "pending",
        sourceType: task.sourceType,
        sourceId: task.sourceId,
        weaknessDimension: task.weaknessDimension,
        targetWeakness: task.targetWeakness || task.weaknessDimension,
        questionText: task.questionText || "",
        questionKind: task.questionKind || "",
        skillKey: task.skillKey || "",
        sourceObservationId: task.sourceObservationId || "",
        isServerTask: true as const,
      }));
    }
    return buildLegacyTasks(trainingData.taskStates).map((task) => ({
      ...task,
      title: t(task.title as Parameters<typeof t>[0]),
      desc: t(task.desc as Parameters<typeof t>[0]),
      taskType: "",
      difficulty: "",
      priority: "",
      status: "",
      sourceType: "",
      sourceId: "",
      weaknessDimension: "",
      targetWeakness: "",
      questionText: "",
      questionKind: "",
      skillKey: "",
      sourceObservationId: "",
      isServerTask: false as const,
    }));
  }, [trainingData.pendingTrainingTasks, trainingData.taskStates, caseScoped, hasServerTasks, directTask, selectedTaskId, t, tCommon]);

  const _weeklyTotal = 28;

  const segment = useMemo(() => getCachedSegment(), []);
  const guidance = useMemo(() => getSegmentGuidance(segment), [segment]);

  const userProfile = useMemo(() => computeUserProfile(analyses), [analyses]);

  const handleTaskClick = useCallback((task: { id: string; href: string; done: boolean }) => {
    track("click_training", { taskId: task.id, done: task.done ? 1 : 0 });
  }, []);

  const refreshTrainingData = useCallback(async () => {
    profileRequestRef.current?.abort();
    const controller = new AbortController();
    profileRequestRef.current = controller;
    try {
      const refreshRes = await fetch(profileUrl, { credentials: "include", cache: "no-store", signal: controller.signal });
      const refreshJson = await refreshRes.json();
      if (!controller.signal.aborted && refreshRes.ok && refreshJson?.success && refreshJson?.data) {
        const next = normalizeTrainingCenterData(refreshJson.data);
        if (next) setTrainingData(next);
      }
    } finally {
      if (profileRequestRef.current === controller) profileRequestRef.current = null;
    }
  }, [profileUrl]);

  const handleRetryTraining = useCallback(async () => {
    if (!retryHistoryRecordId || retryLoading) return;
    setRetryLoading(true);
    setRetryError("");
    setRetrySuccess(false);
    track("click_cta", { cta: "retry_training_from_history", historyRecordId: retryHistoryRecordId });
    try {
      const res = await fetch("/api/training-tasks/retry-from-history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ historyRecordId: retryHistoryRecordId }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const message = json?.error?.message || t("retryGenerateFailed");
        setRetryError(message);
        toast.error(message);
        return;
      }
      setRetrySuccess(true);
      toast.success(json?.data?.alreadyExists ? t("taskRestored") : t("taskRegenerated"));
      await refreshTrainingData();
      const current = new URL(window.location.href);
      current.searchParams.delete("retryTrainingHistoryId");
      router.replace(current.pathname + current.search, { scroll: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : t("networkError");
      setRetryError(message);
      toast.error(message);
    } finally {
      setRetryLoading(false);
    }
  }, [retryHistoryRecordId, retryLoading, refreshTrainingData, router, t]);

  const handleStartTask = useCallback(async (taskId: string) => {
    setActionLoading(taskId);
    try {
      const res = await fetch("/api/training-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: taskId, action: "start" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message || t("taskStartFailed"));
        return;
      }
      const data = json?.data as TrainingTaskStartContext | undefined;
      const targetRoute = data?.targetRoute || "/mock-interview";
      const targetQuery = { taskId, ...(caseId ? { caseId } : {}), ...data?.targetQuery };
      track("click_training", { taskId, action: "start" });
      router.push({ pathname: targetRoute, query: targetQuery } as Parameters<typeof router.push>[0]);
    } catch (err) {
      console.error("Task start error:", err);
      toast.error(t("taskStartFailed"));
    } finally {
      setActionLoading(null);
    }
  }, [caseId, router, t]);

  const handleSkipTask = useCallback(async (taskId: string) => {
    setActionLoading(taskId);
    const settleDraft = captureDraftEntry("trainingAnswers", taskId);
    try {
      const res = await fetch("/api/training-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: taskId, action: "skip", feedback: "用户跳过该训练任务" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message || t("taskSkipFailed"));
        return;
      }
      setDirectTask((current) => current?.id === taskId ? null : current);
      setSelectedTaskId((current) => current === taskId ? null : current);
      settleDraft(null);
      await refreshTrainingData();
    } catch (err) {
      console.error("Task action error:", err);
      toast.error(t("taskSkipFailed"));
    } finally {
      setActionLoading(null);
    }
  }, [refreshTrainingData, t]);

  const handleCreateSkillTask = useCallback(async (taskId: string, action: "create_transfer" | "create_revision") => {
    setActionLoading(taskId);
    try {
      const res = await fetch("/api/training-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: taskId, action }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.error?.message || t("taskStartFailed"));
        return;
      }
      track("click_training", { taskId, action });
      const createdId = typeof json?.data?.id === "string" ? json.data.id : null;
      await Promise.all([refreshTrainingData(), refreshSkillPractice()]);
      if (createdId) setSelectedTaskId(createdId);
    } catch {
      toast.error(t("taskStartFailed"));
    } finally {
      setActionLoading(null);
    }
  }, [refreshSkillPractice, refreshTrainingData, t]);

  const openSelfAssessment = useCallback((task: { id: string; title: string }) => {
    setSelfAssessmentTask(task);
    setSelfAssessment({
      completionLevel: "3",
      difficultyFelt: "medium",
      evidence: "",
      selfScore: "70",
      nextAction: "",
    });
  }, []);

  const submitSelfAssessment = useCallback(async () => {
    if (!selfAssessmentTask) return;
    if (!selfAssessment.selfScore.trim()) {
      toast.error(t("selfScoreRequired"));
      return;
    }
    const selfScore = Number(selfAssessment.selfScore);
    if (!Number.isFinite(selfScore) || selfScore < 0 || selfScore > 100) {
      toast.error(t("scoreRange"));
      return;
    }
    if (selfAssessment.evidence.trim().length < 10) {
      toast.error(t("evidenceTooShort"));
      return;
    }
    if (!selfAssessment.nextAction.trim()) {
      toast.error(t("nextActionPlaceholder"));
      return;
    }

    setActionLoading(selfAssessmentTask.id);
    const settleDraft = captureDraftEntry("trainingAnswers", selfAssessmentTask.id);
    try {
      const res = await fetch("/api/training-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          id: selfAssessmentTask.id,
          action: "complete",
          completionLevel: Number(selfAssessment.completionLevel),
          difficultyFelt: selfAssessment.difficultyFelt,
          evidence: selfAssessment.evidence.trim(),
          selfScore,
          nextAction: selfAssessment.nextAction.trim(),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message || t("taskCompleteFailed"));
        return;
      }
      setSelfAssessmentTask(null);
      setDirectTask((current) => current?.id === selfAssessmentTask.id ? null : current);
      setSelectedTaskId((current) => current === selfAssessmentTask.id ? null : current);
      setCompletionReportId(typeof json?.data?.reportId === "string" ? json.data.reportId : null);
      settleDraft(null);
      await refreshTrainingData();
      toast.success(t("taskCompleted"));
    } catch (err) {
      console.error("Task complete error:", err);
      toast.error(t("taskCompleteFailed"));
    } finally {
      setActionLoading(null);
    }
  }, [refreshTrainingData, selfAssessment, selfAssessmentTask, t]);

  const quickAccessCards = [
    { icon: Brain, label: t("quickReview"), desc: t("quickReviewDesc"), href: "/analysis" },
    ...(caseId === "" ? [] : [{ icon: Mic, label: t("quickMock"), desc: t("quickMockDesc"), href: mockInterviewHref }]),
    { icon: TrendingUp, label: t("quickGrowth"), desc: t("quickGrowthDesc"), href: "/dashboard" },
    { icon: History, label: t("quickHistory"), desc: t("quickHistoryDesc"), href: "/history" },
  ];

  type DisplayTask = (typeof displayTasks)[number];

  // 三栏工作台选中态：优先选中的任务，否则第一个未完成，否则第一个
  const selectedTask: DisplayTask | null = selectedTaskId
    ? displayTasks.find((task) => task.id === selectedTaskId) ?? null
    : displayTasks.find((task) => !task.done) ?? displayTasks[0] ?? null;

  // 回答工作台：每个任务独立 answer/评分状态（answer 经 reducer 保证错误路径不清空）
  const [answerStates, setAnswerStates] = useState<Record<string, AnswerState>>({});
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({});
  const scoreRetries = useRef<Record<string, { current: TrainingScoreRetry | null }>>({});
  useEffect(() => {
    let cancelled = false;
    void loadDesktopDrafts().then((drafts) => {
      if (!cancelled && drafts?.trainingAnswers) setDraftAnswers(drafts.trainingAnswers);
    });
    return () => { cancelled = true; };
  }, []);
  const answerFor = useCallback((taskId: string): AnswerState => {
    return answerStates[taskId] ?? { ...INITIAL_ANSWER_STATE, answer: draftAnswers[taskId] ?? "" };
  }, [answerStates, draftAnswers]);
  const dispatchAnswer = useCallback((taskId: string, action: Parameters<typeof answerStateReducer>[1]) => {
    setAnswerStates((prev) => ({
      ...prev,
      [taskId]: answerStateReducer(prev[taskId] ?? { ...INITIAL_ANSWER_STATE, answer: draftAnswers[taskId] ?? "" }, action),
    }));
  }, [draftAnswers]);

  const handleAiScore = useCallback(async (task: DisplayTask) => {
    const state = answerFor(task.id);
    if (state.loading) return;
    const answer = state.answer.trim();
    if (answer.length < 10) {
      toast.error(t("answerTooShort"));
      return;
    }
    const question = task.questionText
      ? { question: task.questionText }
      : getTrainingScoreQuestion(task.taskType, task.title, t);
    const retry = scoreRetries.current[task.id] ??= { current: null };
    const settleDraft = captureDraftEntry("trainingAnswers", task.id);
    dispatchAnswer(task.id, { type: "SCORE_START" });
    try {
      const { result, error } = await submitTrainingScore(retry, {
        taskId: task.id,
        ...question,
        userAnswer: answer,
        rescore: state.result !== null,
      });
      if (!result) {
        dispatchAnswer(task.id, { type: "SCORE_ERROR", error: error === "training_observation_deleted" ? tCommon("scoreObservationDeleted") : error || t("aiScoreFailed") });
        return;
      }
      dispatchAnswer(task.id, { type: "SCORE_SUCCESS", result });
      settleDraft(null);
      setDirectTask((current) => current?.id === task.id ? null : current);
      setSelectedTaskId((current) => current === task.id ? null : current);
      toast.success(`AI 评分完成：${result.score} 分`);
      await Promise.all([refreshTrainingData().catch(() => {}), refreshSkillPractice()]);
    } catch {
      dispatchAnswer(task.id, { type: "SCORE_ERROR", error: t("networkErrorAnswerKept") });
    }
  }, [answerFor, dispatchAnswer, refreshSkillPractice, refreshTrainingData, t, tCommon]);

  const renderTaskMeta = (task: DisplayTask) => (
    <div className={styles.taskMeta}>
      {task.isServerTask && task.sourceType && (
        <span>
          {t("sourceLabel", { source: SOURCE_TYPE_LABEL_MAP[task.sourceType] ? tCommon(SOURCE_TYPE_LABEL_MAP[task.sourceType]) : task.sourceType })}
        </span>
      )}
      {task.isServerTask && task.weaknessDimension && (
        <span>
          {t("weaknessLabel", { dim: formatTrainingLabel(task.weaknessDimension, tCommon) })}
        </span>
      )}
      {task.isServerTask && task.taskType && (
        <span>
          {TASK_TYPE_LABEL_MAP[task.taskType] ? tCommon(TASK_TYPE_LABEL_MAP[task.taskType]) : task.taskType}
        </span>
      )}
      {task.isServerTask && task.priority && (
        <span>
          {PRIORITY_LABEL_MAP[task.priority] ? tCommon(PRIORITY_LABEL_MAP[task.priority]) : task.priority}
        </span>
      )}
      {task.isServerTask && task.difficulty && (
        <span>
          {t("difficultyLabel", { level: task.difficulty === "easy" ? tCommon("difficulty.easy") : task.difficulty === "hard" ? tCommon("difficulty.hard") : tCommon("difficulty.medium") })}
        </span>
      )}
      {task.isServerTask && task.status && (
        <span>
          {STATUS_LABEL_MAP[task.status] ? tCommon(STATUS_LABEL_MAP[task.status]) : task.status}
        </span>
      )}
    </div>
  );

  const renderSelfAssessmentForm = (taskId: string) => (
    <div className={styles.assessment}>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="text-xs text-muted-foreground">
          {t("completionLevel")}
          <select
            className="mt-1.5 min-h-9 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
            value={selfAssessment.completionLevel}
            onChange={(e) => setSelfAssessment((prev) => ({ ...prev, completionLevel: e.target.value }))}
          >
            {[1, 2, 3, 4, 5].map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          {t("feltDifficulty")}
          <select
            className="mt-1.5 min-h-9 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
            value={selfAssessment.difficultyFelt}
            onChange={(e) => setSelfAssessment((prev) => ({ ...prev, difficultyFelt: e.target.value }))}
          >
            <option value="easy">{tCommon("difficulty.easy")}</option>
            <option value="medium">{tCommon("difficulty.medium")}</option>
            <option value="hard">{tCommon("difficulty.hard")}</option>
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          {t("selfScore")}
          <input
            className="mt-1.5 min-h-9 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
            type="number"
            min={0}
            max={100}
            value={selfAssessment.selfScore}
            onChange={(e) => setSelfAssessment((prev) => ({ ...prev, selfScore: e.target.value }))}
          />
        </label>
      </div>
      <label className="block text-xs text-muted-foreground">
        {t("whatIDid")}
        <textarea
          className="mt-1.5 min-h-20 w-full resize-y rounded-md border bg-background px-2.5 py-2 text-sm"
          value={selfAssessment.evidence}
          onChange={(e) => setSelfAssessment((prev) => ({ ...prev, evidence: e.target.value }))}
          placeholder={t("evidencePlaceholder")}
        />
      </label>
      <label className="block text-xs text-muted-foreground">
        {t("nextActionLabel")}
        <input
          className="mt-1.5 min-h-9 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
          value={selfAssessment.nextAction}
          onChange={(e) => setSelfAssessment((prev) => ({ ...prev, nextAction: e.target.value }))}
          placeholder={t("nextActionPlaceholder")}
        />
      </label>
      <div className="workspace-controls">
        <Button size="sm" variant="ghost" className="h-7 text-xs rounded-lg" onClick={() => setSelfAssessmentTask(null)}>{t("cancel")}</Button>
        <Button size="sm" disabled={actionLoading === taskId} onClick={submitSelfAssessment}>{t("submitSelfAssessment")}</Button>
      </div>
    </div>
  );

  const renderTaskActions = (task: DisplayTask) => (
    <div className={styles.taskActions}>
      <Button
        size="sm"
        variant="outline" className="gap-1"
        disabled={actionLoading === task.id}
        onClick={() => openSelfAssessment(task)}
      >
        <CheckCircle2 className="w-3 h-3" />
        {t("selfAssessComplete")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        disabled={actionLoading === task.id}
        onClick={() => handleSkipTask(task.id)}
      >
        {t("skip")}
      </Button>
      <Button
        size="sm"
        className="gap-1"
        disabled={actionLoading === task.id}
        onClick={() => handleStartTask(task.id)}
      >
        <Play className="w-3 h-3" />
        {t("start")}
      </Button>
    </div>
  );

  // 移动/平板：任务全量列表（行内展开自评，保持既有交互）
  const renderTaskList = () => (
    <section className={styles.editor}>
      <SectionHeader icon={<Target className="w-5 h-5 text-primary" />} title={t("todayTasks")} />
      <div className="mt-4 space-y-3">
        {displayTasks.map((task) => (
          <div key={task.id} className={styles.taskEntry}>
            <div className={styles.taskRow}>
              {task.done ? (
                <CheckCircle2 className="w-5 h-5 text-muted-foreground flex-shrink-0" />
              ) : (
                <Circle className="w-5 h-5 text-muted-foreground flex-shrink-0" />
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className={`text-sm font-medium ${task.done ? "line-through text-muted-foreground" : ""}`}>{task.title}</p>
                  {renderTaskMeta(task)}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">{task.desc}</p>
              </div>
              {task.done ? null : task.isServerTask ? (
                renderTaskActions(task)
              ) : (
                <Link href={task.href as Parameters<typeof Link>[0]["href"]} prefetch={false} onClick={() => handleTaskClick(task)}>
                  <ArrowRight className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                </Link>
              )}
            </div>
            {selfAssessmentTask?.id === task.id && renderSelfAssessmentForm(task.id)}
          </div>
        ))}
      </div>
      {trainingData.completedTrainingTasks.length > 0 && (
        <div className="mt-4 pt-3 border-t border-border/50">
          <p className="text-xs text-muted-foreground mb-2">{t("completedFeedbackNote")}</p>
          <div className="space-y-2">
            {trainingData.completedTrainingTasks.slice(0, 3).map((ct) => (
              <CoachFeedbackCard key={ct.id} task={ct} onRescored={refreshTrainingData} />
            ))}
          </div>
        </div>
      )}
      <div className="mt-4 flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{t("completedProgress", { done: taskProgress.tasksCompleted, total: taskProgress.tasksTotal })}</span>
        <div className="flex-1 mx-3 h-2 rounded-full bg-muted/30 overflow-hidden">
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${taskProgress.tasksTotal > 0 ? Math.round((taskProgress.tasksCompleted / taskProgress.tasksTotal) * 100) : 0}%` }} />
        </div>
        <span className="text-xs font-semibold text-primary">{taskProgress.tasksTotal > 0 ? Math.round((taskProgress.tasksCompleted / taskProgress.tasksTotal) * 100) : 0}%</span>
      </div>
    </section>
  );

  // 已完成训练 AI 教练反馈（两端共用）
  const renderCoachFeedback = () => (
    <section className={styles.section}>
      <SectionHeader icon={<CheckCircle2 className="w-5 h-5 text-muted-foreground" />} title={t("coachFeedbackTitle")} />
      <p className="text-xs text-muted-foreground mt-2 mb-3">{t("completedFeedbackNote")}</p>
      <div className="space-y-2">
        {trainingData.completedTrainingTasks.slice(0, 3).map((ct) => (
          <CoachFeedbackCard key={ct.id} task={ct} onRescored={refreshTrainingData} />
        ))}
      </div>
    </section>
  );

  const renderCoachCard = () => {
    const state = selectedTask ? answerStates[selectedTask.id] ?? INITIAL_ANSWER_STATE : null;
    return (
      <section className={styles.section}>
        <SectionHeader icon={<Sparkles className="w-5 h-5 text-muted-foreground" />} title={t("aiCoach")} />
        {!state || !state.result ? (
          <p className="text-xs text-muted-foreground mt-3 leading-relaxed">
            {t("aiCoachHint")}
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            <div>
              <p className="text-xs font-medium text-muted-foreground">{t("overall")}</p>
              <p className="text-2xl font-bold text-foreground">{state.result.score}<span className="text-xs text-muted-foreground font-normal"> / 100</span></p>
            </div>
            {Object.keys(state.result.rubricBreakdown).length > 0 && (
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1.5">{t("dimensions")}</p>
                <div className="space-y-1.5">
                  {Object.entries(state.result.rubricBreakdown).map(([dim, v]) => (
                    <div key={dim} className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground w-16 flex-shrink-0 truncate">{dim}</span>
                      <div className="flex-1 h-1.5 rounded-full bg-muted/30 overflow-hidden">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(Math.max(Number(v) || 0, 0), 100)}%` }} />
                      </div>
                      <span className="text-xs font-medium w-7 text-right">{v}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {state.result.coachFeedback?.problems && (
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t("keyIssue")}</p>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{state.result.coachFeedback.problems}</p>
              </div>
            )}
            {state.result.feedback && !state.result.coachFeedback?.problems && (
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t("keyIssue")}</p>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{state.result.feedback}</p>
              </div>
            )}
            {(state.result.coachFeedback?.howToFix || state.result.nextAction) && (
              <div>
                <p className="text-xs font-medium text-muted-foreground">{t("improvement")}</p>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{state.result.coachFeedback?.howToFix || state.result.nextAction}</p>
              </div>
            )}
            {state.result.reportId && (
              <Link href={`/history?report=${encodeURIComponent(state.result.reportId)}`} prefetch={false} className="inline-flex text-xs font-medium text-primary underline underline-offset-4">
                {t("openReport")}
              </Link>
            )}
          </div>
        )}
      </section>
    );
  };

  const renderSkillPractice = () => {
    if (!skillPractice) return null;
    const latest = skillPractice.observations[0];
    const source = skillPractice.sourceObservation ?? latest;
    const next = skillPractice.nextTask;
    const delta = skillPractice.transferComparison?.delta;
    const reason = skillPractice.nextReasonKey
      ? t(`skillReason.${skillPractice.nextReasonKey}` as Parameters<typeof t>[0], skillPractice.nextReasonValues)
      : skillPractice.status === "verified" && delta !== undefined
        ? t("skillPracticeVerified", { delta: `${delta > 0 ? "+" : ""}${delta}` })
        : next?.questionKind === "transfer"
          ? t("skillPracticeWaitingTransfer")
          : next
            ? t("skillPracticeWaitingOriginal")
            : t("skillPracticeUnverified");
    const evidenceHref = source
      ? `/growth${caseQuery}#training-observation-${encodeURIComponent(source.attemptId)}`
      : null;

    return (
      <section className={styles.section}>
        <SectionHeader icon={<Target className="w-5 h-5 text-foreground dark:text-foreground" />} title={t("skillPracticeTitle")} />
        <p className="mt-2 text-xs text-muted-foreground">{reason}</p>
        {source && (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("skillPracticeSource")}：{source.evidence}
            {evidenceHref && (
              <Link href={evidenceHref as Parameters<typeof Link>[0]["href"]} className="ml-1 text-primary underline" prefetch={false}>
                {t("viewEvidence")}
              </Link>
            )}
          </p>
        )}
        {skillPractice.evidenceBasis && skillPractice.evidenceBasis.length > 0 && (
          <details className="mt-3 border-t border-border pt-3">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{t("skillEvidenceBasis")}</summary>
            <ul className="mt-2 space-y-1.5">
              {skillPractice.evidenceBasis.map((item) => (
                <li key={item.attemptId} className="flex items-start gap-2 text-xs">
                  <span className={`mt-0.5 size-1.5 shrink-0 rounded-full ${item.used ? "bg-primary" : "bg-border"}`} aria-hidden="true" />
                  <span className={item.used ? "text-foreground" : "text-muted-foreground"}>
                    {item.used ? t("skillEvidenceUsedLabel") : t("skillEvidenceUnusedLabel")} · {item.attemptKind === "transfer" ? t("skillKindTransfer") : item.attemptKind === "revision" ? t("skillKindRevision") : t("skillKindOriginal")} {item.score} — {t(`skillBasis.${item.reasonKey}` as Parameters<typeof t>[0], item.reasonValues)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {next ? (
          <div className="mt-4 border-t border-border pt-4">
            <p className="text-sm font-medium">{next.title}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("skillPracticeQuestion")}：{next.questionText}</p>
            <Button
              size="sm"
              className="mt-3 rounded-xl gap-1"
              onClick={() => setSelectedTaskId(next.id)}
            >
              <Play className="w-3.5 h-3.5" />
              {t("skillPracticeStart")}
            </Button>
          </div>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {latest && (
              <>
                <Button size="sm" variant="outline" className="rounded-xl" disabled={actionLoading === latest.taskId} onClick={() => void handleCreateSkillTask(latest.taskId, "create_revision")}>
                  {t("skillPracticeRetry")}
                </Button>
                {latest.attemptKind !== "transfer" && (
                  <Button size="sm" variant="outline" className="rounded-xl" disabled={actionLoading === latest.taskId} onClick={() => void handleCreateSkillTask(latest.taskId, "create_transfer")}>
                    {t("skillPracticeTransfer")}
                  </Button>
                )}
              </>
            )}
            {!latest && <p className="text-xs text-muted-foreground">{t("skillPracticeNoTask")}</p>}
          </div>
        )}
      </section>
    );
  };

  const renderRecommended = () => (
    <section className={styles.section}>
      {trainingData.nextRecommendedTask ? (
        <>
          <SectionHeader icon={<Zap className="w-5 h-5 text-muted-foreground" />} title={t("recommendedTraining")} />
          <div className="mt-4 max-w-prose">
            <div className="flex items-center gap-2 mb-2">
              <p className="text-sm font-medium">{trainingData.nextRecommendedTask.title}</p>
              <span>
                {trainingData.nextRecommendedTask.difficulty === "easy" ? tCommon("difficulty.easy") : trainingData.nextRecommendedTask.difficulty === "hard" ? tCommon("difficulty.hard") : tCommon("difficulty.medium")}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mb-3">{trainingData.nextRecommendedTask.description}</p>
            <div className={styles.taskMeta + " mb-4"}>
              {trainingData.nextRecommendedTask.sourceType && <span>{t("sourceLabel", { source: SOURCE_TYPE_LABEL_MAP[trainingData.nextRecommendedTask.sourceType] ? tCommon(SOURCE_TYPE_LABEL_MAP[trainingData.nextRecommendedTask.sourceType]) : trainingData.nextRecommendedTask.sourceType })}</span>}
              {trainingData.nextRecommendedTask.weaknessDimension && <span>{t("weaknessLabel", { dim: formatTrainingLabel(trainingData.nextRecommendedTask.weaknessDimension, tCommon) })}</span>}
              {trainingData.nextRecommendedTask.priority && <span>{PRIORITY_LABEL_MAP[trainingData.nextRecommendedTask.priority] ? tCommon(PRIORITY_LABEL_MAP[trainingData.nextRecommendedTask.priority]) : trainingData.nextRecommendedTask.priority}</span>}
            </div>
            <Button
              className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
              size="sm"
              disabled={actionLoading === trainingData.nextRecommendedTask.id}
              onClick={() => handleStartTask(trainingData.nextRecommendedTask!.id)}
            >
              <Play className="w-3.5 h-3.5 mr-1" />
              {t("startTraining")}
              <ArrowRight className="w-3.5 h-3.5 ml-1" />
            </Button>
          </div>
        </>
      ) : (
        <>
          <SectionHeader icon={<Zap className="w-5 h-5 text-muted-foreground" />} title={t("recommendedNext")} />
          <div className="mt-4 max-w-prose">
            <p className="text-sm text-muted-foreground mb-3">{tCommon(guidance.messageKey as Parameters<typeof tCommon>[0])}</p>
            <div className="flex items-center gap-2 flex-wrap">
              <Link href={guidance.primaryHref as Parameters<typeof Link>[0]["href"]} prefetch={false}>
                <Button className="rounded-xl bg-primary text-primary-foreground hover:bg-primary/90" size="sm" onClick={() => track("click_cta", { action: guidance.primaryAction })}>
                  {tCommon(guidance.primaryLabelKey as Parameters<typeof tCommon>[0])}
                  <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Button>
              </Link>
              {guidance.secondaryActions.map((action, i) => (
                <Link key={i} href={action.href as Parameters<typeof Link>[0]["href"]} prefetch={false}>
                  <Button variant="outline" size="sm" className="rounded-xl">
                    {tCommon(action.labelKey as Parameters<typeof tCommon>[0])}
                  </Button>
                </Link>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );

  const renderWeaknessTrend = () => (
    <section className={styles.section}>
      <SectionHeader icon={<TrendingUp className="w-5 h-5 text-primary" />} title={t("weaknessTrendTitle")} />
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-5">
        {(["logic", "expression", "professionalism", "structure", "depth"] as const).map((dim) => {
          const trend = trainingData.weaknessTrend[dim];
          if (!trend) return null;
          const dimLabel = tCommon({ logic: "dimension.logic", expression: "dimension.expression", professionalism: "dimension.professionalism", structure: "dimension.structure", depth: "dimension.depth" }[dim] as Parameters<typeof tCommon>[0]);
          return (
            <div key={dim} className="border-t border-border pt-2">
              <p className="text-xs text-muted-foreground mb-1">{dimLabel}</p>
              <p className="text-lg font-bold">{trend.current}</p>
              <p className={`text-xs font-medium ${trend.trend === "improving" ? "text-muted-foreground" : trend.trend === "declining" ? "text-red-400" : "text-muted-foreground"}`}>
                {trend.trend === "improving" ? "↑" : trend.trend === "declining" ? "↓" : "→"}
                {trend.trend === "improving" ? tCommon("trendImproving") : trend.trend === "declining" ? tCommon("trendDeclining") : tCommon("trendStable")}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );

  const renderQuickAccess = () => (
    <nav className={styles.quickLinks}>
      {quickAccessCards.map((item) => (
        <Link key={item.label} href={item.href as Parameters<typeof Link>[0]["href"]} prefetch={false} title={item.desc}>
          <item.icon size={14} />
          {item.label}
        </Link>
      ))}
    </nav>
  );

  const renderTrainingStats = () => (
    <dl className={styles.activitySummary}>
      <div><dt>{t("reviewCount")}</dt><dd>{trainingData.analysisCount ?? analyses.length}</dd></div>
      <div><dt>{t("drillCount")}</dt><dd>{drillCount}</dd></div>
      <div><dt>{t("streakDaysLabel")}</dt><dd>{streakDays}</dd></div>
      <div><dt>{t("avgScoreLabel")}</dt><dd>{(trainingData.analysisCount ?? analyses.length) ? trainingData.avgScore ?? userProfile.avgScore : "—"}</dd></div>
    </dl>
  );

  return (
    <div className="flex flex-col min-h-screen bg-background">
      <Header />
      <main className={`workspace-page ${styles.page}`}>
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />
        {completionReportId && (
          <p className={styles.completionNotice}>
            {t("reportReady")}{" "}
            <Link href={`/history?report=${encodeURIComponent(completionReportId)}`} prefetch={false}>{t("openReport")}</Link>
          </p>
        )}
        {renderQuickAccess()}

        {retryHistoryRecordId && (
          <section className={styles.notice}>
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold">
                  {t("retryBannerTitle")}
                </p>
                {retryError && (
                  <p className="text-xs text-red-600 dark:text-red-400 mt-1.5 break-words">
                    {retryError}
                  </p>
                )}
                {retrySuccess && (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1.5">
                    {t("retrySuccessNote")}
                  </p>
                )}
                <div className="mt-3 flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={handleRetryTraining}
                    disabled={retryLoading || retrySuccess}
                    variant="outline" className="gap-1.5"
                  >
                    {retryLoading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        {t("retryGenerating")}
                      </>
                    ) : retrySuccess ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {t("retryRegenerated")}
                      </>
                    ) : (
                      <>
                        <Zap className="w-3.5 h-3.5" />
                        {t("retryGenerate")}
                      </>
                    )}
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {t("retrySafeNote")}
                  </span>
                </div>
              </div>
            </div>
          </section>
        )}


        <div className={styles.layout}>
          {/* 左栏：今日任务导航 + 进度（桌面） */}
          <aside className={styles.taskSidebar}>
            <section className={styles.section}>
              <SectionHeader icon={<Target className="w-5 h-5 text-primary" />} title={t("todayTasks")} />
              <div className="mt-3 space-y-1.5">
                {displayTasks.map((task) => {
                  const selected = selectedTaskId === task.id;
                  return (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => setSelectedTaskId(task.id)}
                      aria-pressed={selected}
                      className="w-full text-left hover:bg-muted/50"
                    >
                      <div className="flex items-center gap-2">
                        {task.done ? (
                          <CheckCircle2 className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                        ) : (
                          <Circle className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                        )}
                        <span className={`text-sm font-medium truncate flex-1 ${task.done ? "line-through text-muted-foreground" : ""}`}>{task.title}</span>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5 truncate">{task.desc}</p>
                    </button>
                  );
                })}
              </div>
              <div className="mt-4 pt-3 border-t border-border/50">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">{t("completedProgress", { done: taskProgress.tasksCompleted, total: taskProgress.tasksTotal })}</span>
                  <span className="text-xs font-semibold text-primary">{taskProgress.tasksTotal > 0 ? Math.round((taskProgress.tasksCompleted / taskProgress.tasksTotal) * 100) : 0}%</span>
                </div>
                <div className="mt-2 h-2 rounded-full bg-muted/30 overflow-hidden">
                  <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${taskProgress.tasksTotal > 0 ? Math.round((taskProgress.tasksCompleted / taskProgress.tasksTotal) * 100) : 0}%` }} />
                </div>
              </div>
            </section>
          </aside>

          {/* 中栏：任务工作区 */}
          <div className={styles.main}>
            {/* 移动/平板：任务全量列表 */}
            <div className={styles.mobileTasks}>{renderTaskList()}</div>
            {renderSkillPractice()}

            {/* 选中任务工作卡 */}
            <section className={styles.editor}>
              <SectionHeader icon={<Target className="w-5 h-5 text-primary" />} title={t("todayTasks")} />
              {selectedTask ? (
                <div className="mt-4">
                  <div className={styles.taskRow}>
                    {selectedTask.done ? (
                      <CheckCircle2 className="w-5 h-5 text-muted-foreground flex-shrink-0" />
                    ) : (
                      <Circle className="w-5 h-5 text-muted-foreground flex-shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className={`text-base font-semibold ${selectedTask.done ? "line-through text-muted-foreground" : ""}`}>{selectedTask.title}</p>
                      <div className="mt-1.5">{renderTaskMeta(selectedTask)}</div>
                    </div>
                    {!selectedTask.done && (selectedTask.isServerTask ? renderTaskActions(selectedTask) : (
                      <Link href={selectedTask.href as Parameters<typeof Link>[0]["href"]} prefetch={false} onClick={() => handleTaskClick(selectedTask)}>
                        <ArrowRight className="w-4 h-4 text-muted-foreground" />
                      </Link>
                    ))}
                  </div>
                  <p className="text-sm text-muted-foreground mt-3 leading-relaxed">{selectedTask.desc}</p>
                  {selfAssessmentTask?.id === selectedTask.id && renderSelfAssessmentForm(selectedTask.id)}

                  {/* 回答工作台：真实作答 + AI 评分 + 重新评分（answer 经 reducer 保留） */}
                  {!selectedTask.done && selectedTask.isServerTask && (
                    <div className="mt-5 pt-4 border-t border-border/50">
                      <div className="grid grid-cols-2 gap-3 mb-3">
                        <div>
                          <p className="text-xs font-medium text-muted-foreground">{t("trainingType")}</p>
                          <p className="text-sm font-medium mt-0.5">{TASK_TYPE_LABEL_MAP[selectedTask.taskType || ""] ? tCommon(TASK_TYPE_LABEL_MAP[selectedTask.taskType || ""]) : selectedTask.taskType || "-"}</p>
                        </div>
                        <div>
                          <p className="text-xs font-medium text-muted-foreground">{t("goal")}</p>
                          <p className="text-sm mt-0.5">{selectedTask.desc}</p>
                        </div>
                      </div>
                      <p className="text-xs font-medium text-muted-foreground mb-1">{t("question")}</p>
                      <p className={styles.prompt}>
                        {selectedTask.questionText || getTrainingScoreQuestion(selectedTask.taskType, selectedTask.title, t).question}
                      </p>
                      <p className="text-xs font-medium text-muted-foreground mb-1">{t("yourAnswer")}</p>
                      <textarea
                        className="w-full min-h-28 resize-y rounded-md border bg-background px-3 py-2 text-sm"
                        placeholder={t("answerPlaceholder")}
                        value={answerFor(selectedTask.id).answer}
                        disabled={answerFor(selectedTask.id).loading}
                        maxLength={20_000}
                        onChange={(e) => {
                          const answer = e.target.value;
                          dispatchAnswer(selectedTask.id, { type: "SET_ANSWER", answer });
                          void saveDesktopDraft({ trainingAnswers: { [selectedTask.id]: answer || null } });
                        }}
                      />
                      {(answerStates[selectedTask.id]?.error) && (
                        <p className="text-xs text-red-400 mt-2">{answerStates[selectedTask.id]!.error}</p>
                      )}
                      <div className="flex items-center justify-end gap-2 mt-3">
                        <Button
                          size="sm"
                          className="h-8 text-xs rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                          disabled={answerFor(selectedTask.id).loading || answerFor(selectedTask.id).answer.trim().length < 10}
                          onClick={() => handleAiScore(selectedTask)}
                        >
                          {answerStates[selectedTask.id]?.loading ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Sparkles className="w-3 h-3 mr-1" />}
                          {answerStates[selectedTask.id]?.result ? t("rescore") : t("submitAiScore")}
                        </Button>
                      </div>

                      {/* AI 评分结果（同工作区内展示，编辑器保留） */}
                      {answerStates[selectedTask.id]?.result && (
                        <div className="mt-4 space-y-3">
                          <div className="flex items-center gap-3">
                            <span className="text-2xl font-bold text-foreground">{answerStates[selectedTask.id]!.result!.score}</span>
                            <span className="text-xs text-muted-foreground">/ 100</span>
                            <span className="text-xs text-muted-foreground">{tCommon("scoreSource.ai")}</span>
                          </div>
                          {Object.keys(answerStates[selectedTask.id]!.result!.rubricBreakdown).length > 0 && (
                            <div className="space-y-1.5">
                              {Object.entries(answerStates[selectedTask.id]!.result!.rubricBreakdown).map(([dim, v]) => (
                                <div key={dim} className="flex items-center gap-2">
                                  <span className="text-xs text-muted-foreground w-20 flex-shrink-0">{dim}</span>
                                  <div className="flex-1 h-1.5 rounded-full bg-muted/30 overflow-hidden">
                                    <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(Math.max(Number(v) || 0, 0), 100)}%` }} />
                                  </div>
                                  <span className="text-xs font-medium w-8 text-right">{v}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <p className="text-sm text-muted-foreground">{answerStates[selectedTask.id]!.result!.feedback}</p>
                          {answerStates[selectedTask.id]!.result!.nextAction && (
                            <p className="text-sm text-primary">{answerStates[selectedTask.id]!.result!.nextAction}</p>
                          )}
                          {answerStates[selectedTask.id]!.result!.reportId && (
                            <Link href={`/history?report=${encodeURIComponent(answerStates[selectedTask.id]!.result!.reportId!)}`} prefetch={false} className="inline-flex text-xs font-medium text-primary underline underline-offset-4">
                              {t("openReport")}
                            </Link>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-4 max-w-prose py-4">
                  <p className="text-sm font-medium">{t("allDoneToday")}</p>
                  <p className="text-xs text-muted-foreground mt-1">{t("allDoneDesc")}</p>
                </div>
              )}
            </section>

            {/* 已完成训练 AI 教练反馈（两端共用） */}
            {trainingData.completedTrainingTasks.length > 0 && renderCoachFeedback()}

            {/* 分析报告（两端共用） */}
            {latestGapReport && (
              <section className={styles.section}>
                <div className="flex items-center gap-2 mb-1">
                  <SectionHeader icon={<Target className="w-5 h-5 text-muted-foreground" />} title={t("roleGapSection")} />
                </div>
                <div className="flex items-center gap-1 mt-1 mb-3">
                  <span className="text-xs"></span>
                  <span className="text-xs text-muted-foreground">{tAgents("fromRoleGap")}</span>
                </div>
                <div className="mt-2 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">{t("gapScore")}</span>
                    <span className="text-lg font-bold text-muted-foreground">{latestGapReport.gapScore}/100</span>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-primary mb-1.5">{t("topSkillToBuild")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {latestGapReport.top3SkillsToBuild.map((skill, i) => (
                        <span key={i} className="text-xs px-2 py-0.5 rounded-md bg-primary/10 text-primary">{["logic", "expression", "professionalism", "structure", "depth"].includes(skill) ? tCommon(`dimension.${skill}` as Parameters<typeof tCommon>[0]) : skill}</span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-red-400 mb-1.5">{t("mostLikelyFailPoint")}</p>
                    <p className="text-sm text-red-400">{latestGapReport.mostLikelyFailPoint}</p>
                  </div>
                </div>
              </section>
            )}

            {latestWeakReport && (
              <section className={styles.section}>
                <div className="flex items-center gap-2 mb-1">
                  <SectionHeader icon={<AlertTriangle className="w-5 h-5 text-red-400" />} title={t("weakPointsSection")} />
                </div>
                <div className="flex items-center gap-1 mt-1 mb-3">
                  <span className="text-xs"></span>
                  <span className="text-xs text-muted-foreground">{tAgents("fromWeakPoints")}</span>
                </div>
                <div className="mt-2 space-y-3">
                  {latestWeakReport.top3WeakPoints.map((wp, i) => (
                    <div key={i} className="flex items-start gap-2 text-sm">
                      <span className="text-red-400 font-bold">{i + 1}</span>
                      <div className="flex-1 min-w-0">
                        <span className="text-muted-foreground">{wp}</span>
                        <div className="flex items-center gap-1 mt-1">
                          <span className="text-xs">{getAttributionIcon(wp)}</span>
                          <span className="text-xs text-muted-foreground">{getAttributionLabel(wp, tAgents)}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                  <Link href={mockInterviewHref} prefetch={false}>
                    <Button size="sm" className="rounded-xl mt-2 gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90">
                      <Mic className="w-3.5 h-3.5" />
                      {t("targetedMock")}
                    </Button>
                  </Link>
                </div>
              </section>
            )}

            {latestStarStories && latestStarStories.length > 0 && (
              <section className={styles.section}>
                <div className="flex items-center gap-2 mb-1">
                  <SectionHeader icon={<BookOpen className="w-5 h-5 text-primary" />} title={t("starStoriesSection")} />
                </div>
                <div className="flex items-center gap-1 mt-1 mb-3">
                  <span className="text-xs"></span>
                  <span className="text-xs text-muted-foreground">{tAgents("fromPersona")}</span>
                </div>
                <div className="mt-2 space-y-3">
                  {latestStarStories.slice(0, 2).map((story, i) => (
                    <div key={i} className="border-t border-border py-3">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs px-2 py-0.5 rounded-md bg-primary/10 text-primary font-medium">{story.type}</span>
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2">{story.memorizableVersion}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {companySessions.length > 0 && (
              <section className={styles.section}>
                <div className="flex items-center gap-2 mb-1">
                  <SectionHeader icon={<Building2 className="w-5 h-5 text-primary" />} title={t("companyTrainingSection")} />
                </div>
                <div className="flex items-center gap-1 mt-1 mb-3">
                  <span className="text-xs"></span>
                  <span className="text-xs text-muted-foreground">{tAgents("fromCompanyStyle")}</span>
                </div>
                <div className="mt-2 space-y-3">
                  {companySessions.slice(0, 3).map((session, i) => (
                    <div key={i} className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3">
                      <div>
                        <p className="text-sm font-medium">{session.companyName}</p>
                        <p className="text-xs text-muted-foreground">{session.styleType} · {t("scoreUnit", { score: session.score })}</p>
                      </div>
                      <Link href={mockInterviewHref} prefetch={false}>
                        <Button size="sm" className="rounded-lg h-7 text-xs gap-1 bg-primary text-primary-foreground hover:bg-primary/90">
                          <Mic className="w-3 h-3" />
                          {t("reSimulate")}
                        </Button>
                      </Link>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <details className={styles.supporting}>
              <summary>{t("aiCoach")}</summary>
              {renderCoachCard()}
              {(!caseScoped || trainingData.nextRecommendedTask) && renderRecommended()}
              {Object.keys(trainingData.weaknessTrend).length > 0 && renderWeaknessTrend()}
              {!caseScoped && <MissionPlanCard />}
            </details>
            {!caseScoped && renderTrainingStats()}

            <section className={styles.nextStep}>
              <div>
                <h3>{t("nextStepTitle")}</h3>
                <p>
                  {trainingData.completedTrainingTasks.length > 0
                    ? t("nextStepDesc")
                    : trainingData.pendingTrainingTasks.length > 0
                      ? t("nextStepHistoryPending")
                      : t("nextStepHistoryEmpty")}
                </p>
              </div>
              {trainingData.completedTrainingTasks.length > 0 && (
                <Link href="/history" prefetch={false}>{t("nextStepHistory")}</Link>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
