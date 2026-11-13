"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatTrainingLabel } from "@/lib/training-labels";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

export interface TrainingTaskContext {
  id: string;
  taskId: string;
  sourceType: string;
  sourceId: string;
  weaknessDimension: string;
  targetWeakness: string;
  taskType: string;
  title: string;
  description: string;
  difficulty: string;
  priority: string;
  status: string;
  preScore: number;
  postScore: number;
  feedback: string;
  nextAction: string;
  targetRoute: string;
  targetQuery: Record<string, string>;
  scoringRubric: string[];
  questionText?: string;
  questionKind?: string;
  skillKey?: string;
  sourceObservationId?: string;
  rubricKey?: string;
  rubricVersion?: string;
  parentTaskId?: string;
}

const SOURCE_TYPE_KEYS_TO_ZH: Record<string, string> = {
  analysis: "匹配分析",
  role_task: "岗位任务",
  mock_interview: "模拟面试",
  sprint: "冲刺计划",
  interview_outcome: "面试结果",
  failure_debrief: "失败复盘",
};
const TASK_TYPE_KEYS_TO_ZH: Record<string, string> = {
  project_deep_dive: "项目深挖",
  star_rewrite: "STAR 重写",
  pressure_mock: "压力模拟",
  motivation_answer: "动机回答",
  technical_explain: "技术讲解",
  risk_fix: "风险修复",
  next_round_preparation: "下一轮准备",
};
const SOURCE_TYPE_LABEL_KEYS: Record<string, string> = {
  analysis: "sourceType.analysis",
  role_task: "sourceType.role_task",
  mock_interview: "sourceType.mock_interview",
  sprint: "sourceType.sprint",
  interview_outcome: "sourceType.interview_outcome",
  failure_debrief: "sourceType.failure_debrief",
};

const TASK_TYPE_LABEL_KEYS: Record<string, string> = {
  project_deep_dive: "taskType.project_deep_dive",
  star_rewrite: "taskType.star_rewrite",
  pressure_mock: "taskType.pressure_mock",
  motivation_answer: "taskType.motivation_answer",
  technical_explain: "taskType.technical_explain",
  risk_fix: "taskType.risk_fix",
  next_round_preparation: "taskType.next_round_preparation",
};

function getTaskIdFromParams(searchParams: URLSearchParams) {
  return searchParams.get("taskId") || "";
}

export function buildTrainingTaskContextText(task: TrainingTaskContext | null) {
  if (!task) return "";
  return [
    `训练任务：${task.title}`,
    `来源：${SOURCE_TYPE_KEYS_TO_ZH[task.sourceType] || task.sourceType}`,
    `弱点：${task.targetWeakness || task.weaknessDimension}`,
    `任务类型：${TASK_TYPE_KEYS_TO_ZH[task.taskType] || task.taskType}`,
    `训练目标：${task.description}`,
    `评分标准：${task.scoringRubric.join("；")}`,
  ].join("\n");
}

export function useTrainingTaskContext() {
  const searchParams = useSearchParams();
  const taskId = getTaskIdFromParams(searchParams);
  const [task, setTask] = useState<TrainingTaskContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!taskId) return;

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setLoading(true);
    });
    fetch(`/api/training-tasks?id=${encodeURIComponent(taskId)}`, { credentials: "include", cache: "no-store" })
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (cancelled) return;
        if (ok && json?.success && json.data) {
          setTask(json.data as TrainingTaskContext);
          setError("");
        } else {
          setTask(null);
          setError(json?.error?.message || "training_task_not_found");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTask(null);
          setError("training_task_load_failed");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [taskId]);

  const activeTask = taskId && task?.id === taskId ? task : null;
  return { taskId, task: activeTask, loading: taskId ? loading : false, error: taskId ? error : "" };
}

export function TrainingTaskPanel({ task, loading, error, emphasis }: { task: TrainingTaskContext | null; loading?: boolean; error?: string; emphasis?: string }) {
  const t = useTranslations("trainingCenter");
  const tCommon = useTranslations("common");
  if (!task && !loading && !error) return null;
  const status = task?.status;
  const statusLabel = status === "pending" || status === "doing" || status === "completed" || status === "skipped"
    ? tCommon(`status.${status}`)
    : null;

  return (
    <section className="workspace-section" aria-label={emphasis || t("thisTrainingTask")}>
      {loading && <p role="status" className="text-sm text-muted-foreground">{t("readingTask")}</p>}
      {error && !loading && <p role="alert" className="text-sm text-destructive">{t("taskReadFailed")}</p>}
      {task && !loading && (
        <div className="max-w-[800px] space-y-3">
          <h2 className="text-[15px] font-semibold">{task.title}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{task.description}</p>
          <p className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>{t("sourceLabel", { source: tCommon((SOURCE_TYPE_LABEL_KEYS[task.sourceType] ?? "caseStatus.uncategorized") as Parameters<typeof tCommon>[0]) })}</span>
            <span>{t("weaknessLabel", { dim: formatTrainingLabel(task.targetWeakness || task.weaknessDimension, (key) => tCommon(key as Parameters<typeof tCommon>[0])) })}</span>
            <span>{t("taskTypeLabel", { type: tCommon((TASK_TYPE_LABEL_KEYS[task.taskType] ?? "caseStatus.uncategorized") as Parameters<typeof tCommon>[0]) })}</span>
            {statusLabel && <span>{statusLabel}</span>}
          </p>
          {task.scoringRubric.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-xs font-medium">{t("scoringRubric")}</h3>
              <ul className="list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-muted-foreground">
                {task.scoringRubric.map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function TrainingTaskCompletionPanel({ task }: { task: TrainingTaskContext | null }) {
  const t = useTranslations("trainingCenter");
  const tCommon = useTranslations("common");
  const [completionLevel, setCompletionLevel] = useState("3");
  const [difficultyFelt, setDifficultyFelt] = useState("medium");
  const [evidence, setEvidence] = useState("");
  const [selfScore, setSelfScore] = useState("70");
  const [nextAction, setNextAction] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);

  const canSubmit = useMemo(() => {
    const score = Number(selfScore);
    return Boolean(task?.id) && evidence.trim().length >= 10 && nextAction.trim().length >= 2 && Boolean(selfScore.trim()) && Number.isFinite(score) && score >= 0 && score <= 100;
  }, [evidence, nextAction, selfScore, task?.id]);

  const submit = useCallback(async () => {
    if (!task) return;
    const score = Number(selfScore);
    if (!selfScore.trim() || !Number.isFinite(score) || score < 0 || score > 100) {
      toast.error(t("scoreRange"));
      return;
    }
    if (evidence.trim().length < 10) {
      toast.error(t("evidenceTooShort"));
      return;
    }
    if (nextAction.trim().length < 2) {
      toast.error(t("nextActionRequired"));
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/training-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          id: task.id,
          action: "complete",
          completionLevel: Number(completionLevel),
          difficultyFelt,
          evidence: evidence.trim(),
          selfScore: score,
          nextAction: nextAction.trim(),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message || t("taskCompleteFailed"));
        return;
      }
      setCompleted(true);
      toast.success(t("taskCompleted"));
    } catch {
      toast.error(t("taskCompleteFailed"));
    } finally {
      setSubmitting(false);
    }
  }, [completionLevel, difficultyFelt, evidence, nextAction, selfScore, task, t]);

  if (!task || task.status === "completed" || task.status === "skipped") return null;

  return (
    <section className="workspace-section" aria-labelledby="training-self-assessment">
      <h2 id="training-self-assessment" className="mb-4 text-[15px] font-semibold">{t("selfAssessmentTitle")}</h2>
      {completed ? (
        <div className="flex max-w-[800px] flex-wrap items-center gap-x-5 gap-y-2">
          <p role="status" className="text-sm text-muted-foreground">{t("taskCompleted")}</p>
          <Link href="/training-center" prefetch={false} className="workspace-text-link">
            {t("title")}
          </Link>
        </div>
      ) : (
        <form
          className="max-w-[800px] space-y-4"
          aria-busy={submitting}
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && !submitting) void submit();
          }}
        >
          <div className="grid max-w-[520px] grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              {t("completionLevel")}
              <select className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-[13px] font-normal focus-visible:outline-2 focus-visible:outline-ring" value={completionLevel} onChange={(e) => setCompletionLevel(e.target.value)}>
                {[1, 2, 3, 4, 5].map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              {t("feltDifficulty")}
              <select className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-[13px] font-normal focus-visible:outline-2 focus-visible:outline-ring" value={difficultyFelt} onChange={(e) => setDifficultyFelt(e.target.value)}>
                {(["easy", "medium", "hard"] as const).map((value) => (
                  <option key={value} value={value}>{tCommon(`difficulty.${value}`)}</option>
                ))}
              </select>
            </label>
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              {t("selfScore")}
              <Input className="h-9 rounded-md text-[13px] font-normal md:text-[13px]" type="number" min={0} max={100} step="any" value={selfScore} onChange={(e) => setSelfScore(e.target.value)} />
            </label>
          </div>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("whatIDid")}
            <Textarea className="min-h-20 rounded-md text-[13px] font-normal md:text-[13px]" value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder={t("evidencePlaceholder")} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t("nextActionLabel")}
            <Input className="h-9 rounded-md text-[13px] font-normal md:text-[13px]" value={nextAction} onChange={(e) => setNextAction(e.target.value)} placeholder={t("nextActionPlaceholder")} />
          </label>
          <div className="workspace-controls">
            <Button type="submit" disabled={!canSubmit || submitting}>
              {submitting ? tCommon("loading") : t("submitSelfAssessment")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
