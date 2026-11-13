"use client";

import { useEffect, useState, useRef } from "react";
import type { AnalysisResult, DrillTask, DrillResult } from "@/lib/types";
import type { ApiResponse } from "@/lib/api-contract";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Play, CheckCircle2, Loader2, TrendingUp, TrendingDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { saveDrillResult as saveLocalDrillResult, getDrillResultsForAnalysis } from "@/lib/storage";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { inferDrillIndex, loadAnalysisDrills, migrateLegacyAnalysisDrillsFor, saveAnalysisDrillResult } from "@/lib/analysis-drills-client";
import { toast } from "sonner";

interface DrillPlanViewProps {
  drills: DrillTask[];
  analysisId: string;
}

export function DrillPlanView({ drills, analysisId }: DrillPlanViewProps) {
  const t = useTranslations("drill");
  const tAnalysis = useTranslations("analysis");
  const tErr = useTranslations("errors");
  const [activeDrill, setActiveDrill] = useState<number | null>(null);
  const [userAnswer, setUserAnswer] = useState("");
  const [drillResults, setDrillResults] = useState<Record<number, DrillResult>>({});
  const [persistedResults, setPersistedResults] = useState<DrillResult[]>([]);
  const [evaluatingDrill, setEvaluatingDrill] = useState<number | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const evaluatingDrillRef = useRef<number | null>(null);
  const userAnswerRef = useRef("");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const desktop = Boolean(getDesktopBridge());
      let migrated: DrillResult[] = [];
      let results: DrillResult[] = [];
      if (desktop) {
        try {
          migrated = await migrateLegacyAnalysisDrillsFor(analysisId, drills);
          results = await loadAnalysisDrills(analysisId);
        } catch {
          results = [...migrated, ...getDrillResultsForAnalysis(analysisId)];
        }
      } else {
        results = getDrillResultsForAnalysis(analysisId);
      }
      if (cancelled) return;
      const used = new Set<number>();
      const mapped: Record<number, DrillResult> = {};
      for (const result of results) {
        const index = inferDrillIndex(result, drills, used);
        if (index === undefined || used.has(index)) continue;
        used.add(index);
        mapped[index] = { ...result, drillIndex: index };
      }
      setPersistedResults(results);
      setDrillResults(mapped);
    };
    void load();
    return () => { cancelled = true; };
  }, [analysisId, drills]);

  const startDrill = (index: number) => {
    setActiveDrill(index);
    setUserAnswer("");
    setEvaluatingDrill(null);
  };

  const submitDrillAnswer = async (index: number) => {
    if (!userAnswer.trim()) return;
    const answerSnapshot = userAnswer;
    userAnswerRef.current = answerSnapshot;
    evaluatingDrillRef.current = index;
    setEvaluatingDrill(index);
    setEvaluating(true);
    setActiveDrill(null);

    const drill = drills[index];
    const prompt = `${drill.prompt}\n\n评价标准：${drill.evaluationCriteria}\n\n用户的回答：\n<user_answer>\n${answerSnapshot}\n</user_answer>`;

    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ content: prompt, jobType: "general", saveToDb: false }),
      });

      if (!res.ok) {
        toast.error(tErr("analysisFailed"));
        return;
      }

      const data: ApiResponse<{ result: AnalysisResult }> = await res.json();
      const result = data.data?.result;
      if (!data.success || !result) {
        toast.error(tErr("analysisFailed"));
        return;
      }

      const drillResult: DrillResult = {
        id: `${analysisId}-drill-${index}-${Date.now()}`,
        drillType: drills[index].type,
        analysisId,
        drillIndex: index,
        createdAt: new Date().toISOString(),
        userAnswer: answerSnapshot,
        score: typeof result.overallScore === "number" ? result.overallScore : 0,
        feedback: typeof result.summary === "string" ? result.summary : "",
        dimensions: result.dimensions,
      };
      if (getDesktopBridge()) {
        try {
          await saveAnalysisDrillResult(drillResult);
        } catch {
          toast.error(t("saveFailed"));
          return;
        }
      } else {
        saveLocalDrillResult(drillResult);
      }
      setDrillResults((prev) => ({ ...prev, [index]: drillResult }));
    } catch {
      toast.error(tErr("networkError"));
    } finally {
      setEvaluatingDrill(null);
      evaluatingDrillRef.current = null;
      setEvaluating(false);
    }
  };

  const getDrillTypeLabel = (type: string): string => {
    const key = type as Parameters<typeof t>[0];
    try { return t(key); } catch { return type; }
  };

  const latestResult = persistedResults.length > 0
    ? [...persistedResults].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    : null;
  const hasPreviousResult = latestResult !== null;

  return (
    <section className="workspace-section space-y-3">
      <h3 className="text-sm font-semibold">{t("title")}</h3>
      <p className="text-sm text-muted-foreground">{t("subtitle")}</p>

      <div className="divide-y divide-border border-t border-border">
        {drills.map((drill, i) => {
          const result = drillResults[i];
          const isActive = activeDrill === i;
          const isEvaluating = evaluatingDrill === i;

          return (
            <article key={i} className="space-y-3 py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-[235px]">
                  <div className="mb-1 flex flex-wrap items-baseline gap-2">
                    <h4 className="font-medium text-sm">{getDrillTypeLabel(drill.type)}</h4>
                    <span className="break-words text-xs text-muted-foreground">{drill.targetWeakness}</span>
                  </div>
                  <p className="break-words text-sm leading-relaxed text-muted-foreground">{drill.prompt}</p>
                  <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">{drill.evaluationCriteria}</p>
                </div>
                <div className="flex-shrink-0">
                  {result ? (
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-5 h-5 text-green-500" />
                      <span className="text-sm font-bold text-green-500">{result.score}{tAnalysis("points")}</span>
                    </div>
                  ) : isEvaluating ? (
                    <Loader2 className="w-5 h-5 animate-spin text-primary" />
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => startDrill(i)}
                      className="gap-1"
                      disabled={evaluating}
                    >
                      <Play className="w-3 h-3" />
                      {t("startDrill")}
                    </Button>
                  )}
                </div>
              </div>

              {isActive && !result && !isEvaluating && (
                <div className="space-y-3 pt-2 border-t border-border/50">
                  <Textarea
                    value={userAnswer}
                    onChange={(e) => setUserAnswer(e.target.value)}
                    placeholder={t("yourAnswer")}
                    aria-label={t("yourAnswer")}
                    className="min-h-[100px] rounded-md"
                  />
                  <div className="workspace-controls">
                    <Button
                      size="sm"
                      onClick={() => submitDrillAnswer(i)}
                      disabled={!userAnswer.trim()}
                      className="gap-1"
                    >
                      <Play className="w-3 h-3" />
                      {t("submitAnswer")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setActiveDrill(null)}
                    >
                      {t("complete")}
                    </Button>
                  </div>
                </div>
              )}

              {isEvaluating && (
                <div className="pt-2 border-t border-border/50">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("evaluating")}
                  </div>
                </div>
              )}

              {result && (
                <div className="pt-2 border-t border-border/50 space-y-2">
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-medium">{t("score")}: </span>
                    <span className="text-lg font-bold text-primary">{result.score}</span>
                    {hasPreviousResult && latestResult && (
                      <span className={`text-xs flex items-center gap-1 ${result.score >= latestResult.score ? "text-green-500" : "text-red-500"}`}>
                        {result.score >= latestResult.score ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        {t("compareWithLast")}: {result.score >= latestResult.score ? "+" : ""}{result.score - latestResult.score}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{result.feedback}</p>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
