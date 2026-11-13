"use client";


import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ClipboardCheck, RotateCcw } from "lucide-react";
import { JobSelector } from "./job-selector";
import type { JobType } from "@/lib/types";

import { GlassCard } from "@/components/ui/glass-card";
import { useTranslations } from "next-intl";

interface TranscriptInputProps {
  transcript: string;
  onTranscriptChange: (value: string) => void;
  jobType: JobType;
  onJobTypeChange: (value: JobType) => void;
  analyzing: boolean;
  onAnalyze: () => void;
  onReset: () => void;
  error: string;
}

export function TranscriptInput({
  transcript,
  onTranscriptChange,
  jobType,
  onJobTypeChange,
  analyzing,
  onAnalyze,
  onReset,
  error,
}: TranscriptInputProps) {
  const t = useTranslations("input");





  return (
    <GlassCard className="p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-base">{t("cardTitle")}</h3>

      </div>
      <JobSelector value={jobType} onChange={onJobTypeChange} />
      <Textarea
        placeholder={t("placeholder")}
        value={transcript}
        onChange={(e) => onTranscriptChange(e.target.value)}
        className="min-h-[200px] sm:min-h-[240px] bg-background/50"
      />
      <div className="flex items-center gap-3">
        <Button onClick={onAnalyze} disabled={analyzing} className="gap-2">
          <ClipboardCheck className="w-4 h-4" />
          {analyzing ? t("analyzing") : t("analyze")}
        </Button>
        <Button variant="outline" onClick={onReset} disabled={analyzing} className="gap-2">
          <RotateCcw className="w-4 h-4" />
          {t("reset")}
        </Button>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
    </GlassCard>
  );
}
