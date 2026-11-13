"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import styles from "./workbench.module.css";

interface CoachData {
  strategy: { source: "ai" | "fallback" } | null;
  todayAdvice: {
    action: string;
    reason: string;
    expectedGain: string;
    taskId?: string;
  } | null;
}

export function CoachAdviceCard() {
  const t = useTranslations("dashboard");
  const [data, setData] = useState<CoachData | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/career-coach", { credentials: "include", cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const json = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && json?.success) setData(json.data);
        else setNotice(t("coachAdviceError"));
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotice(t("coachAdviceError"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [t]);

  async function generate() {
    if (generating) return;
    setGenerating(true);
    setNotice(null);
    try {
      const response = await fetch("/api/career-coach/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      });
      const json = await response.json();
      if (response.ok && json?.success) {
        setData({ strategy: json.data.strategy, todayAdvice: json.data.todayAdvice ?? null });
        if (json.data.source === "cached") setNotice(t("coachAdviceAlreadyToday"));
      } else {
        setNotice(t(json?.error === "career_goal_required" ? "coachAdviceNoGoal" : "coachAdviceError"));
      }
    } catch {
      setNotice(t("coachAdviceError"));
    } finally {
      setGenerating(false);
    }
  }

  if (loading) return <p className={styles.disclosureBody} role="status">{t("loading")}</p>;

  const strategy = data?.strategy;
  const advice = data?.todayAdvice;

  return (
    <div className={styles.disclosureBody}>
      {advice ? (
        <>
          <p className="font-medium">{advice.action}</p>
          <p className={styles.description}>{advice.reason}</p>
          {strategy && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t(strategy.source === "ai" ? "coachAdviceSourceAi" : "coachAdviceSourceFallback")}
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground">{notice ?? t("coachAdviceEmpty")}</p>
      )}
      {advice && notice && <p className={styles.description} role="status">{notice}</p>}
      <div className={styles.actions}>
        {advice?.taskId ? (
          <Link href="/training-center" className={styles.textLink} prefetch={false}>{t("coachAdviceGoTask")}</Link>
        ) : (
          <button type="button" className={styles.secondaryButton} onClick={() => void generate()} disabled={generating}>
            {generating
              ? t(strategy ? "coachAdviceRefreshing" : "coachAdviceGenerating")
              : t(strategy ? "coachAdviceRefresh" : "coachAdviceGenerate")}
          </button>
        )}
      </div>
    </div>
  );
}
