"use client";

import { useTranslations } from "next-intl";

interface StepIndicatorProps {
  currentStep: 1 | 2 | 3;
}

const STEPS = [1, 2, 3] as const;

export function StepIndicator({ currentStep }: StepIndicatorProps) {
  const t = useTranslations("steps");
  const stepLabels = [t("step1Label"), t("step2Label"), t("step3Label")];

  return (
    <nav aria-label={t("step1Label")} className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {STEPS.map((step, index) => (
        <span key={step} className="flex items-center gap-2">
          <span aria-current={step === currentStep ? "step" : undefined} className={step === currentStep ? "font-medium text-foreground" : undefined}>
            {step}. {stepLabels[index]}
          </span>
          {index < STEPS.length - 1 && <span aria-hidden="true" className="text-border">/</span>}
        </span>
      ))}
    </nav>
  );
}