"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import styles from "@/components/mock-interview/interview-workspace.module.css";
import { track, trackPageView, trackPageLeave } from "@/lib/tracker";
import { getTrainingScoreQuestion, submitTrainingScore, type TrainingScoreRetry } from "@/lib/training-answer-state";
import { captureDraftEntry, useTrainingAnswerDraft } from "@/lib/desktop-drafts-client";
import { MockInterview } from "@/components/mock-interview/mock-interview";
import { ErrorBoundary } from "@/components/error-boundary";
import { Loader2 } from "lucide-react";
import { TrainingTaskCompletionPanel, TrainingTaskPanel, useTrainingTaskContext } from "@/components/training-task/training-task-context";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "@/i18n/navigation";
import { toast } from "sonner";

export default function MockInterviewPage() {
  const t = useTranslations("mockInterview");
  const tCommon = useTranslations("common");
  const tTraining = useTranslations("trainingCenter");
  const caseId = useSearchParams().get("caseId") || undefined;
  const { task, loading: taskLoading, error: taskError } = useTrainingTaskContext();
  const [aiAnswer, setAiAnswer] = useTrainingAnswerDraft(task?.id);
  const [aiScoring, setAiScoring] = useState(false);
  const [aiScoreResult, setAiScoreResult] = useState<{ score: number; feedback: string; nextAction: string; reportId?: string | null } | null>(null);
  const [hasMockInterview, setHasMockInterview] = useState(false);
  const scoreRetry = useRef<TrainingScoreRetry | null>(null);

  useEffect(() => {
    let cancelled = false;
    const checkHistory = async () => {
      try {
        const res = await fetch("/api/growth-profile", { credentials: "include", cache: "no-store" });
        const json = await res.json();
        if (!cancelled && res.ok && json?.success && json?.data) {
          const trainings = Array.isArray(json.data.recentTrainings) ? json.data.recentTrainings : [];
          setHasMockInterview(trainings.some((r: { type?: string }) => r.type === "mock_interview"));
        }
      } catch {}
    };
    void checkHistory();
    return () => { cancelled = true; };
  }, []);

  const isProjectDeepDive = task?.taskType === "project_deep_dive" && task?.status !== "completed" && task?.status !== "skipped";
  const isStarRewrite = task?.taskType === "star_rewrite" && task?.status !== "completed" && task?.status !== "skipped";
  const showAiScore = isProjectDeepDive || isStarRewrite;
  const aiScorePlaceholder = isStarRewrite ? t("starPlaceholder") : t("deepDivePlaceholder");
  const aiScoreLabel = isStarRewrite ? t("starScoreLabel") : t("deepDiveScoreLabel");

  const handleAiScore = useCallback(async () => {
    if (!task || aiScoring) return;
    const answer = aiAnswer.trim();
    if (!answer || answer.length < 10) {
      toast.error(t("answerTooShort"));
      return;
    }
    setAiScoring(true);
    const settleDraft = captureDraftEntry("trainingAnswers", task.id);
    try {
      const { result, error } = await submitTrainingScore(scoreRetry, {
        taskId: task.id,
        ...(task.questionText
          ? { question: task.questionText }
          : getTrainingScoreQuestion(task.taskType, task.title, tTraining)),
        userAnswer: answer,
        rescore: false,
      });
      if (!result) {
        toast.error(error === "training_observation_deleted" ? tCommon("scoreObservationDeleted") : error || t("aiScoreFailed"));
        return;
      }
      settleDraft(null);
      setAiScoreResult(result);
      toast.success(tTraining("scoreUnit", { score: result.score }));
    } catch {
      toast.error(t("aiScoreFailed"));
    } finally {
      setAiScoring(false);
    }
  }, [task, aiAnswer, aiScoring, t, tCommon, tTraining]);

  useEffect(() => {
    trackPageView("mock-interview");
    track("click_mock_interview");
    return () => {
      trackPageLeave("mock-interview");
    };
  }, []);

  return (
    <div className="flex flex-col min-h-screen bg-background">
      <Header />

      <main className={`workspace-page ${styles.page}`}>
        <WorkspaceHeading title={t("title")} description={t("desc")} />

        <ErrorBoundary>
          <TrainingTaskPanel task={task} loading={taskLoading} error={taskError} />
          <MockInterview key={caseId} caseId={caseId} taskContext={task} />
          <TrainingTaskCompletionPanel task={task} />

          {showAiScore && (
            <section className="workspace-section" aria-labelledby="interview-ai-score">
              <h2 id="interview-ai-score" className="mb-4 text-[15px] font-semibold">{aiScoreLabel}</h2>
              {aiScoreResult ? (
                <div className="max-w-[800px] space-y-3 text-sm leading-relaxed">
                  <p role="status" className="flex items-baseline gap-2 tabular-nums">
                    <strong className="text-xl font-semibold">{aiScoreResult.score}</strong>
                    <span className="text-xs text-muted-foreground">/ 100</span>
                  </p>
                  <p className="whitespace-pre-wrap break-words">{aiScoreResult.feedback}</p>
                  <p className="whitespace-pre-wrap break-words text-muted-foreground">{aiScoreResult.nextAction}</p>
                  {aiScoreResult.reportId && (
                    <Link href={`/history?report=${encodeURIComponent(aiScoreResult.reportId)}`} className="workspace-text-link" prefetch={false}>
                      {t("openReport")}
                    </Link>
                  )}
                </div>
              ) : (
                <form className="max-w-[800px] space-y-3" aria-busy={aiScoring} onSubmit={(event) => {
                  event.preventDefault();
                  void handleAiScore();
                }}>
                  <Textarea
                    className="min-h-24 rounded-md text-[13px] md:text-[13px]"
                    aria-label={t("yourAnswer")}
                    placeholder={aiScorePlaceholder}
                    value={aiAnswer}
                    onChange={(e) => setAiAnswer(e.target.value)}
                    disabled={aiScoring}
                    maxLength={20_000}
                  />
                  <div className="workspace-controls">
                    <Button
                      type="submit"
                      disabled={aiScoring || !aiAnswer.trim() || aiAnswer.trim().length < 10}
                    >
                      {aiScoring && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                      {aiScoring ? tCommon("scoring") : tTraining("submitAiScore")}
                    </Button>
                  </div>
                </form>
              )}
            </section>
          )}

          <section className={`workspace-section ${styles.nextStep}`} aria-labelledby="interview-next-step">
            <div>
              <h2 id="interview-next-step">{t("nextStepTitle")}</h2>
              <p>{hasMockInterview ? t("nextStepDesc") : t("nextStepLockedDesc")}</p>
            </div>
            {hasMockInterview && (
              <Link href={caseId ? `/training-center?caseId=${encodeURIComponent(caseId)}` : "/training-center"} prefetch={false} className="workspace-text-link">
                {t("nextStepTraining")}
              </Link>
            )}
          </section>
        </ErrorBoundary>
      </main>
    </div>
  );
}
