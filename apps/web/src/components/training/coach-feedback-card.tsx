"use client";

import { useState, useRef, startTransition } from "react";
import { useTranslations } from "next-intl";
import { formatTrainingLabel } from "@/lib/training-labels";
import { Button } from "@/components/ui/button";
import { getTrainingScoreQuestion, submitTrainingScore, type TrainingScoreRetry } from "@/lib/training-answer-state";
import { captureDraftEntry, useTrainingAnswerDraft } from "@/lib/desktop-drafts-client";
import { ChevronDown, RotateCcw, X } from "lucide-react";

function getField(feedback: string | undefined, key: string): string {
  if (!feedback) return "";
  const line = String(feedback).split("\n").find((item) => item.startsWith(`${key}:`));
  return line ? line.replace(`${key}:`, "").trim() : "";
}

interface CoachTask {
  id: string;
  title: string;
  taskType?: string;
  weaknessDimension?: string;
  postScore?: number;
  questionText?: string;
  feedback?: string;
  nextAction?: string;
}

interface CoachFeedbackCardProps {
  task: CoachTask;
  onRescored?: (taskId: string, newScore: number) => void;
}

const TASK_TYPE_LABEL_KEYS: Record<string, string> = {
  technical_explain: "taskType.technical_explain",
  motivation_answer: "taskType.motivation_answer",
  pressure_mock: "taskType.pressure_mock",
  star_rewrite: "taskType.star_rewrite",
  risk_fix: "taskType.risk_fix",
  project_deep_dive: "taskType.project_deep_dive",
  next_round_preparation: "taskType.next_round_preparation",
};

export function CoachFeedbackCard({ task, onRescored }: CoachFeedbackCardProps) {
  const tCommon = useTranslations("common");
  const tTraining = useTranslations("trainingCenter");
  const [expanded, setExpanded] = useState(false);
  const [rescoreOpen, setRescoreOpen] = useState(false);
  const [answer, setAnswer] = useTrainingAnswerDraft(rescoreOpen ? task.id : undefined);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ score: number; previousScore: number; coach: Record<string, string>; nextAction: string } | null>(null);
  const [error, setError] = useState("");
  const scoreRetry = useRef<TrainingScoreRetry | null>(null);

  const coach = {
    problems: getField(task.feedback, "coachProblems"),
    why: getField(task.feedback, "coachWhy"),
    howToFix: getField(task.feedback, "coachHowToFix"),
    structure: getField(task.feedback, "coachStructure"),
    next: getField(task.feedback, "coachNext"),
  };
  const hasCoach = coach.problems || coach.why || coach.howToFix || coach.structure || coach.next;

  const handleRescore = async () => {
    if (answer.trim().length < 10 || submitting) return;
    const settleDraft = captureDraftEntry("trainingAnswers", task.id);
    setSubmitting(true);
    setError("");
    try {
      const { result: score, error: scoreError } = await submitTrainingScore(scoreRetry, {
        taskId: task.id,
        ...(task.questionText ? { question: task.questionText } : getTrainingScoreQuestion(task.taskType, task.title, tTraining)),
        userAnswer: answer,
        rescore: true,
      });
      if (!score) {
        setError(scoreError === "training_observation_deleted" ? tCommon("scoreObservationDeleted") : scoreError || tCommon("scoreFailed"));
        return;
      }
      settleDraft(null);
      startTransition(() => {
        setResult({
          score: score.score,
          previousScore: task.postScore ?? 0,
          coach: score.coachFeedback ?? {},
          nextAction: score.nextAction,
        });
      });
      onRescored?.(task.id, score.score);
    } catch {
      setError(tCommon("scoreFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const improvement = result ? result.score - result.previousScore : 0;

  return (
    <article className="border-b border-border">
      <button
        type="button"
        aria-expanded={expanded}
        className="flex w-full flex-wrap items-baseline gap-x-3 gap-y-1 py-3 text-left hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setExpanded((v) => !v)}
      >
        <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`} />
        <span className="text-sm font-medium flex-1 min-w-0">{task.title}</span>
        {task.taskType && (
          <span className="text-xs text-muted-foreground">
            {tCommon((TASK_TYPE_LABEL_KEYS[task.taskType] ?? "caseStatus.uncategorized") as Parameters<typeof tCommon>[0])}
          </span>
        )}
        <span className="text-xs tabular-nums text-muted-foreground">
          {typeof task.postScore === "number" ? tTraining("scoreUnit", { score: task.postScore }) : "—"}
        </span>
      </button>

      {expanded && (
        <div className="max-w-prose space-y-4 pb-4 pl-7">
          {task.weaknessDimension && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {tTraining("weaknessLabel", { dim: formatTrainingLabel(task.weaknessDimension, tCommon) })}
            </div>
          )}

          {hasCoach ? (
            <div className="space-y-2.5">
              {coach.problems && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-foreground">{tCommon("whereBad")}</div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{coach.problems}</p>
                </div>
              )}
              {coach.why && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-foreground">{tCommon("why")}</div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{coach.why}</p>
                </div>
              )}
              {coach.howToFix && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-foreground">{tCommon("howToFix")}</div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{coach.howToFix}</p>
                </div>
              )}
              {coach.structure && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-foreground">{tCommon("goodStructure")}</div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{coach.structure}</p>
                </div>
              )}
              {coach.next && (
                <div>
                  <div className="mb-1 text-xs font-semibold text-foreground">{tCommon("nextImprovement")}</div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{coach.next}</p>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {tCommon("noCoachFeedback")}
            </p>
          )}

          {task.nextAction && <p className="text-[11px] text-muted-foreground">{tTraining("nextActionLabel")} · {task.nextAction}</p>}

          {!result && (
            <div className="flex items-center gap-2 pt-1">
              <Button size="xs" className="gap-1.5 rounded-lg" onClick={() => setRescoreOpen(true)}>
                <RotateCcw className="w-3 h-3" />
                {tTraining("rescore")}
              </Button>
            </div>
          )}

          {result && (
            <div className="space-y-3 border-t border-border pt-4">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-muted-foreground">{tCommon("thisRoundScore")}</span>
                <span className="text-lg font-bold tabular-nums">{result.score}</span>
                <span className="text-[10px] text-muted-foreground">({tTraining("scoreUnit", { score: result.previousScore })})</span>
                <span className={`text-xs tabular-nums font-medium ${improvement >= 0 ? "text-primary" : "text-destructive"}`}>
                  {improvement >= 0 ? `+${improvement} 分` : `${improvement} 分`}
                </span>
              </div>
              {result.coach.problems && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">哪里不好：{result.coach.problems}</p>}
              {result.coach.howToFix && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">如何修改：{result.coach.howToFix}</p>}
              {result.coach.next && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">下次提升：{result.coach.next}</p>}
              {result.nextAction && <p className="text-[11px] text-muted-foreground">{tTraining("nextActionLabel")} · {result.nextAction}</p>}
              <Button size="xs" variant="ghost" className="rounded-lg" onClick={() => { setRescoreOpen(true); setResult(null); }}>
                <RotateCcw className="w-3 h-3 mr-1" />
                {tTraining("rescore")}
              </Button>
            </div>
          )}
        </div>
      )}

      {rescoreOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => !submitting && setRescoreOpen(false)}>
          <div className="w-full max-w-lg space-y-3 rounded-md border border-border bg-background p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{tTraining("rescore")} · {task.title}</h3>
              <button type="button" aria-label={tTraining("cancel")} onClick={() => setRescoreOpen(false)} className="rounded-md p-1 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground">{tCommon("reviseHint")}</p>
            <textarea
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              disabled={submitting}
              maxLength={20_000}
              rows={6}
              placeholder={tCommon("pasteRevised")}
              className="w-full resize-y rounded-md border border-input bg-background p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
            />
            {error && <p className="text-xs text-red-500">{error}</p>}
            <div className="workspace-controls">
              <Button size="sm" variant="ghost" className="rounded-lg" onClick={() => setRescoreOpen(false)} disabled={submitting}>
                {tTraining("cancel")}
              </Button>
              <Button size="sm" className="gap-1.5 rounded-lg" onClick={handleRescore} disabled={submitting || answer.trim().length < 10}>
                {submitting ? tCommon("scoring") : tCommon("submitAndScore")}
                <RotateCcw className="w-3 h-3" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
