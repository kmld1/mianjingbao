"use client";

import type { AnalysisResult } from "@/lib/types";
import { ScoreRing } from "./score-ring";
import { PerQuestionList } from "./per-question";
import { StrengthsWeaknesses } from "./strengths-weaknesses";
import { Suggestions } from "./suggestions";
import { Copy, Bookmark, ClipboardCheck, Loader2, ArrowRight, Briefcase } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard, GlassCardLg, SectionHeader, ScoreBadge } from "@/components/ui/glass-card";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

interface AnalysisResultViewProps {
  result: AnalysisResult;
  onGeneratePlan: () => void;
  generatingPlan: boolean;
}

export function AnalysisResultView({ result, onGeneratePlan, generatingPlan }: AnalysisResultViewProps) {
  const t = useTranslations("analysis");
  const tDimensions = useTranslations("dimensions");

  const handleCopy = async () => {
    const dimLines = result.dimensions
      ? Object.entries(result.dimensions).map(([k, v]) => `- ${tDimensions(k as Parameters<typeof tDimensions>[0])}：${v}`).join("\n")
      : "";
    const text = `${t("overallScore")}：${result.overallScore}${t("points")}
${dimLines ? `\n${t("dimensionScores")}：\n${dimLines}` : ""}

${result.summary}

${t("strengths")}：
${result.strengths.join("\n")}

${t("weaknesses")}：
${result.weaknesses.join("\n")}

${t("suggestions")}：
${result.suggestions.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;

    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("copied"));
    } catch {
      toast.error("Copy failed");
    }
  };

  const handleSave = () => {
    toast.success(t("saved"));
  };

  return (
    <div className="space-y-5 animate-fade-in-up">
      <GlassCardLg className="p-6">
        <ScoreRing score={result.overallScore} dimensions={result.dimensions} />
      </GlassCardLg>

      <GlassCard className="p-5">
        <SectionHeader icon={<ClipboardCheck className="w-5 h-5" />} title={t("overallScore")} />
        <p className="text-sm text-muted-foreground leading-relaxed">{result.summary}</p>
      </GlassCard>

      <PerQuestionList questions={result.perQuestion} />
      <StrengthsWeaknesses strengths={result.strengths} weaknesses={result.weaknesses} />
      <Suggestions suggestions={result.suggestions} />

      {result.nextBestAction && (
        <GlassCard className="p-4">
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
              <ArrowRight className="w-4 h-4 text-primary" />
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-0.5">{t("nextBestAction")}</p>
              <p className="text-sm font-medium">{result.nextBestAction}</p>
            </div>
          </div>
        </GlassCard>
      )}

      {result.roleFitSummary && (
        <GlassCard className="p-5">
          <SectionHeader icon={<Briefcase className="w-5 h-5" />} title={t("roleFit")} />
          <div className="flex items-center gap-3 mb-3">
            <ScoreBadge score={result.roleFitSummary.fitScore} size="lg" />
            <span className="text-sm text-muted-foreground">{t("points")}</span>
          </div>
          <p className="text-sm text-muted-foreground mb-3">{result.roleFitSummary.gapAnalysis}</p>
          <div className="flex flex-wrap gap-1.5">
            {result.roleFitSummary.bestFitRoles.map((role, i) => (
              <span key={i} className="text-xs px-2.5 py-1 rounded-lg bg-primary/10 text-primary">{role}</span>
            ))}
          </div>
        </GlassCard>
      )}

      <div className="flex flex-wrap justify-center gap-3 pt-2">
        <Button variant="outline" onClick={handleCopy} className="gap-2 rounded-xl">
          <Copy className="w-4 h-4" />
          {t("copyReport")}
        </Button>
        <Button variant="outline" onClick={handleSave} className="gap-2 rounded-xl">
          <Bookmark className="w-4 h-4" />
          {t("saveRecord")}
        </Button>
        <Button onClick={onGeneratePlan} disabled={generatingPlan} className="gap-2 rounded-xl">
          {generatingPlan ? <Loader2 className="w-4 h-4 animate-spin" /> : <ClipboardCheck className="w-4 h-4" />}
          {generatingPlan ? t("generatingPlan") : t("generatePlan")}
        </Button>
      </div>
    </div>
  );
}
