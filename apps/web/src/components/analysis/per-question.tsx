"use client";

import { useId, useState } from "react";
import type { PerQuestion } from "@/lib/types";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";

interface PerQuestionListProps {
  questions: PerQuestion[];
}

export function PerQuestionList({ questions }: PerQuestionListProps) {
  const t = useTranslations("analysis");
  const listId = useId();
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  if (!questions || questions.length === 0) return null;

  return (
    <ol className="divide-y divide-border border-t border-border">
      {questions.map((question, index) => {
        const isExpanded = expandedIndex === index;
        const detailId = listId + "-question-" + index;
        const notes = [
          [t("interviewerIntent"), question.interviewerIntent],
          [t("problemDiagnosis"), question.problemDiagnosis],
          [t("betterDirection"), question.betterAnswerDirection],
          [t("drillSuggestion"), question.drillSuggestion],
          [t("followUpQuestion"), question.followUpQuestion],
          [t("improvementTip"), question.improvementTip],
        ];

        return (
          <li key={index}>
            <button
              type="button"
              className="grid w-full cursor-pointer grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-3 py-3 text-left hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-ring"
              aria-expanded={isExpanded}
              aria-controls={isExpanded ? detailId : undefined}
              onClick={() => setExpandedIndex(isExpanded ? null : index)}
            >
              <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">{index + 1}</span>
              <span className="break-words text-sm font-medium leading-relaxed">{question.question}</span>
              <span className="flex items-center gap-2 pt-0.5 text-xs tabular-nums text-muted-foreground">
                {question.score}{t("points")}
                <ChevronDown className={"size-3.5 shrink-0 " + (isExpanded ? "rotate-180" : "")} aria-hidden="true" />
              </span>
            </button>

            {isExpanded && <div id={detailId} className="ml-8 space-y-4 pb-4">
              <div className="border-l border-border pl-3">
                <h4 className="text-xs font-medium text-muted-foreground">{t("yourAnswer")}</h4>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{question.answer}</p>
              </div>
              <dl className="space-y-3">
                {notes.map(([label, value]) => value && (
                  <div key={label}>
                    <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                    <dd className="mt-1 break-words text-sm leading-relaxed">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>}
          </li>
        );
      })}
    </ol>
  );
}
