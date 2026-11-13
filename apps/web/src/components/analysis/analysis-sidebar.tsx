"use client";

import { useTranslations } from "next-intl";
import type { AnalysisResult } from "@/lib/types";
import { toReadinessVM } from "@/lib/dashboard-view-model";
import { ScoreRing } from "./score-ring";
import { Button } from "@/components/ui/button";

export interface TrainingPlanState {
  hasPending: boolean;
  hasAnalysis: boolean;
}

/**
 * 岗位诊断侧栏：准备度（不足证据显示待评估）、Top gaps → 训练动作。
 * 不伪造分数；所有值来自真实 Analysis 结果。
 */
export function AnalysisSidebar({
  result,
  trainingPlan,
  onGenerateTraining,
  onContinueTraining,
  onStartAnalysis,
}: {
  result: AnalysisResult | null;
  trainingPlan: TrainingPlanState;
  onGenerateTraining?: () => void;
  onContinueTraining?: () => void;
  onStartAnalysis?: () => void;
}) {
  const t = useTranslations("analysis");
  const readiness = toReadinessVM({
    score: result?.overallScore ?? null,
    evaluated: typeof result?.overallScore === "number",
  });

  const gaps = (result?.weaknesses ?? []).slice(0, 3);

  return (
    <aside className="min-w-0 border-t border-border pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
      <section className="pb-5">
        <h2 className="text-sm font-semibold">{t("offerReadiness")}</h2>
        <div className="mt-2">
          {readiness.score === null ? (
            <p className="text-sm text-muted-foreground">{t("pendingEvaluation")}</p>
          ) : (
            <ScoreRing score={readiness.score} dimensions={result?.dimensions} />
          )}
        </div>
        {readiness.state === "evaluated" && (
          <p className="mt-1 text-xs text-muted-foreground">{t("trainingReferenceNote")}</p>
        )}
      </section>

      {gaps.length > 0 && (
        <section className="workspace-section">
          <h2 className="text-sm font-semibold">{t("topGaps")}</h2>
          <ul className="mt-2 list-disc space-y-2 pl-4">
            {gaps.map((gap) => (
              <li key={gap} className="break-words text-sm leading-relaxed text-muted-foreground">
                {gap}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="workspace-section">
        {trainingPlan.hasPending ? (
          <>
            <p className="text-sm font-medium">{t("trainingReady")}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={onContinueTraining}
              className="mt-3"
            >
              {t("continueTraining")}
            </Button>
          </>
        ) : result ? (
          <>
            <p className="text-sm font-medium">{t("generateTargetedTraining")}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={onGenerateTraining}
              className="mt-3"
            >
              {t("generateTraining")}
            </Button>
          </>
        ) : (
          <>
            <p className="text-sm font-medium">{t("noAnalysisYet")}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={onStartAnalysis}
              className="mt-3"
            >
              {t("startAnalysis")}
            </Button>
          </>
        )}
      </section>
    </aside>
  );
}
