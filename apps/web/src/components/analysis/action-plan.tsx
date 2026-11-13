"use client";

import type { ActionPlan } from "@/lib/types";
import { useTranslations } from "next-intl";

interface ActionPlanViewProps {
  plan: ActionPlan;
}

export function ActionPlanView({ plan }: ActionPlanViewProps) {
  const t = useTranslations("actionPlan");

  const RESOURCE_LABELS: Record<string, string> = {
    article: t("article"),
    video: t("video"),
    practice: t("practice"),
    book: t("book"),
  };

  return (
    <section className="workspace-section space-y-4">
      <h3 className="text-sm font-semibold">{t("title")}</h3>
      {plan.focusAreas && plan.focusAreas.length > 0 && (
        <dl className="text-sm">
          <dt className="text-xs font-medium text-muted-foreground">{t("focusArea")}</dt>
          <dd className="mt-1 break-words leading-relaxed">{plan.focusAreas.join(" / ")}</dd>
        </dl>
      )}

      {plan.weeklyTasks && plan.weeklyTasks.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("weeklyTasks")}</h4>
          <ol className="divide-y divide-border border-t border-border">
            {plan.weeklyTasks.map((task, i) => (
              <li key={i} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-start gap-2 py-2.5">
                <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">{task.day.replace("Day", "").replace("D", "")}</span>
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{task.task}</p>
                  <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">{task.description}</p>
                </div>
                <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">{task.estimatedMinutes}{t("minutes")}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {plan.resources && plan.resources.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("resources")}</h4>
          <ul className="divide-y divide-border border-t border-border">
            {plan.resources.map((resource, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 break-words">{resource.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{RESOURCE_LABELS[resource.type] || resource.type}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
