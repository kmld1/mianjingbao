"use client";

import { useTranslations } from "next-intl";
import { deadlineRemainingLabel, toDeadlineState, toReadinessVM } from "@/lib/dashboard-view-model";

export interface CommandData {
  goal?: { role?: string; company?: string; deadline?: string | null } | null;
  readiness?: { score?: number | null; evaluated?: boolean } | null;
  topWeakness?: string | null;
  todayTask?: { title?: string; kind?: string } | null;
}

/**
 * 首屏作战面板：目标 + 准备度 + 最大弱点 + 今日任务。
 * 无数据时如实显示「待评估」，绝不伪造分数。
 */
export function CareerCommandPanel({ data, onStartTraining, onStartAnalysis }: { data: CommandData; onStartTraining?: () => void; onStartAnalysis?: () => void }) {
  const t = useTranslations();
  const readiness = toReadinessVM({ score: data.readiness?.score ?? null, evaluated: data.readiness?.evaluated ?? false });
  const deadlineState = data.goal?.deadline ? toDeadlineState(data.goal.deadline) : "none";

  return (
    <section className="rounded-2xl border border-border bg-card p-6" aria-label={t("dashboard.title")}>
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("dashboard.goal")}</p>
          <h2 className="mt-1 truncate text-xl font-semibold tracking-tight">
            {data.goal?.role ?? t("dashboard.noGoal")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {data.goal?.company ? `${data.goal.company} · ` : ""}
            {deadlineState === "none" ? t("dashboard.noDeadline") : deadlineRemainingLabel(data.goal!.deadline!)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("dashboard.offerReadiness")}</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">
            {readiness.state === "evaluated" ? readiness.score : t("dashboard.pendingEvaluation")}
          </p>
          {readiness.state === "evaluated" && readiness.levelLabel && (
            <p className="text-xs text-muted-foreground">{t(`dashboard.level.${readiness.levelLabel}`)}</p>
          )}
        </div>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("dashboard.topWeakness")}</p>
          <p className="mt-1.5 text-sm font-medium">{data.topWeakness ?? t("dashboard.pendingEvaluation")}</p>
        </div>
        <div className="rounded-xl border border-border p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("dashboard.todayTask")}</p>
          <p className="mt-1.5 text-sm font-medium">{data.todayTask?.title ?? t("dashboard.noTaskYet")}</p>
          <button
            type="button"
            onClick={data.todayTask ? onStartTraining : onStartAnalysis}
            className="mt-3 inline-flex rounded-full bg-[#0066cc] px-4 py-1.5 text-sm font-medium text-white transition-transform active:scale-95"
          >
            {data.todayTask ? t("dashboard.startTraining") : t("dashboard.startAnalysis")}
          </button>
        </div>
      </div>
    </section>
  );
}
