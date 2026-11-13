"use client";

import type { ScoreDimensions } from "@/lib/types";
import { useTranslations } from "next-intl";

interface ScoreRingProps {
  score: number;
  dimensions?: ScoreDimensions;
}

export function getScoreColor(score: number): string {
  if (score >= 80) return "#10b981";
  if (score >= 60) return "#6366f1";
  if (score >= 40) return "#f59e0b";
  return "#ef4444";
}

export function getScoreLabel(score: number, t: (key: string) => string): string {
  if (score >= 90) return t("scoreExcellent");
  if (score >= 75) return t("scoreGood");
  if (score >= 60) return t("scoreAverage");
  return t("scoreNeedsWork");
}

export function ScoreRing({ score, dimensions }: ScoreRingProps) {
  const t = useTranslations("analysis");
  const tDimensions = useTranslations("dimensions");
  return (
    <div className="w-full max-w-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="sr-only">{t("overallScore")}</span>
        <span className="text-3xl font-semibold tabular-nums tracking-tight">{score}<span className="ml-1 text-xs font-normal text-muted-foreground">{t("points")}</span></span>
        <span className="text-xs text-muted-foreground">{getScoreLabel(score, t)}</span>
      </div>
      {dimensions && (
        <dl className="mt-4 divide-y divide-border">
          {Object.entries(dimensions).map(([key, value]) => (
            <div key={key} className="flex items-baseline justify-between gap-3 py-1.5 text-xs">
              <dt className="text-muted-foreground">{tDimensions(key)}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
