"use client";

import { useState, useEffect } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Loader2, CheckCircle2, Circle, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

interface MissionStepDto {
  id: string;
  sort: number;
  title: string;
  description: string;
  kind: string;
  taskId: string;
  status: string;
  taskStatus?: string;
  taskPriority?: string;
}

interface MissionDto {
  id: string;
  date: string;
  title: string;
  summary: string;
  status: string;
  completion: number;
  source: "ai" | "fallback";
  generatedAt: string;
  steps: MissionStepDto[];
}

const KIND_HREFS: Record<string, string> = {
  training: "/training-center",
  review: "/interview-review",
  mock: "/mock-interview",
  prep: "/analysis",
};

export function MissionPlanCard() {
  const t = useTranslations("mission");
  const locale = useLocale();
  const [mission, setMission] = useState<MissionDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionStepId, setActionStepId] = useState("");
  const [generating, setGenerating] = useState(false);
  
  useEffect(() => {
    let cancelled = false;
    fetch("/api/missions/today", { credentials: "include", cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled && json.success) setMission(json.data as MissionDto);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = () => {
    fetch("/api/missions/today", { credentials: "include", cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (json.success) setMission(json.data as MissionDto);
      })
      .catch(() => {});
  };

  const handleStepStatus = async (step: MissionStepDto, status: "done" | "skipped") => {
    if (!mission || actionStepId) return;
    setActionStepId(step.id);
    try {
      const res = await fetch(`/api/missions/${mission.id}/steps/${step.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (json.success) {
        setMission((prev) => {
          if (!prev) return prev;
          const steps = prev.steps.map((s) => (s.id === step.id ? { ...s, status } : s));
          return { ...prev, steps, completion: json.data.completion, status: json.data.status };
        });
      }
    } finally {
      setActionStepId("");
    }
  };

  const handleGenerate = async () => {
    if (generating) return;
    setGenerating(true);
    try {
      const res = await fetch("/api/missions/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ locale }),
      });
      const json = await res.json();
      if (json.success) {
        setMission(json.data.mission as MissionDto);
      } else if (json?.errorCode === "payment_required" && json?.error === "career_pro_required") {
              } else {
        refresh();
      }
    } catch {
      refresh();
    } finally {
      setGenerating(false);
    }
  };

  if (loading || !mission) return null;

  const doneCount = mission.steps.filter((s) => s.status === "done").length;
  const completed = mission.status === "completed";

  return (
    <section className="workspace-section" aria-label={mission.title}>
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="workspace-section-title">{mission.title}</h3>
            <span className="text-xs text-muted-foreground">
              {mission.source === "ai" ? t("aiSource") : t("ruleSource")}
            </span>
            {completed && (
              <span className="text-xs font-medium text-primary">
                {t("completed")}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">{mission.summary}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={handleGenerate}
          disabled={generating}
          className="rounded-lg h-8 text-xs gap-1.5 flex-shrink-0"
        >
          {generating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {generating ? t("generating") : t("aiGenerate")}
        </Button>
      </div>

      <div className="flex items-center gap-3 mb-4">
        <div aria-hidden="true" className="h-1 flex-1 overflow-hidden rounded-sm bg-muted">
          <div
            className="h-full bg-primary"
            style={{ width: `${mission.completion}%` }}
          />
        </div>
        <span className="text-xs font-semibold tabular-nums text-muted-foreground">
          {doneCount}/{mission.steps.length} · {mission.completion}%
        </span>
      </div>



      <ol className="divide-y divide-border border-y border-border">
        {mission.steps.map((step) => {
          const isDone = step.status === "done";
          const isSkipped = step.status === "skipped";
          const href = KIND_HREFS[step.kind] ?? "/training-center";
          const busy = actionStepId === step.id;
          return (
            <li key={step.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2.5">
                {busy ? (
                  <Loader2 className="w-4.5 h-4.5 text-muted-foreground animate-spin flex-shrink-0" />
                ) : isDone ? (
                  <CheckCircle2 className="w-4.5 h-4.5 text-primary flex-shrink-0" />
                ) : isSkipped ? (
                  <XCircle className="w-4.5 h-4.5 text-muted-foreground/40 flex-shrink-0" />
                ) : (
                  <Circle className="w-4.5 h-4.5 text-muted-foreground flex-shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs tabular-nums text-muted-foreground">{step.sort}.</span>
                    <p className={`text-sm font-medium ${isDone ? "line-through text-muted-foreground" : isSkipped ? "text-muted-foreground" : ""}`}>
                      {step.title}
                    </p>
                    {step.taskPriority === "high" && !isDone && (
                      <span className="text-xs text-muted-foreground">
                        {t("highPriority")}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">{step.description}</p>
                </div>
                {!isDone && !isSkipped && (
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="rounded-lg h-7 text-xs text-muted-foreground hover:text-foreground"
                      disabled={!!actionStepId}
                      onClick={() => handleStepStatus(step, "skipped")}
                    >
                      {t("skip")}
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs gap-1"
                      disabled={!!actionStepId}
                      onClick={() => handleStepStatus(step, "done")}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      {t("done")}
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs" render={<Link href={href} prefetch={false} />} nativeButton={false}>
                      {t(`go_${step.kind}` as Parameters<typeof t>[0])}
                    </Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
