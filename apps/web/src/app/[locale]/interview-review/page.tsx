"use client";

import { useState, useEffect, useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

interface RoundSummary {
  roundIndex: number;
  question: string;
  score: number;
  feedback: string;
}

interface SessionItem {
  id: string;
  mode: string;
  status: string;
  targetRole: string;
  createdAt: string;
  overallScore: number | null;
  totalRounds: number;
  roundCount: number;
  avgRoundScore: number;
  rounds: RoundSummary[];
}

interface RoundDetail extends RoundSummary {
  answer: string;
  improvementTip: string;
}

interface SessionDetail {
  id: string;
  mode: string;
  targetRole: string;
  createdAt: string;
  overallScore: number | null;
  totalRounds: number;
  rounds: RoundDetail[];
}

interface CompareData {
  summary: string;
  improved: string[];
  regressed: string[];
  kept: string[];
  dimensionDiffs: Record<string, number>;
  roundComparisons: Array<{ roundIndex: number; question: string; oldScore: number; newScore: number; insight: string }>;
  advice: string[];
}

const DIM_KEYS = ["logic", "expression", "professionalism", "structure", "depth"] as const;

export default function InterviewReviewPage() {
  const t = useTranslations("interviewReview");
  const tDimensions = useTranslations("dimensions");
  const locale = useLocale();
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, SessionDetail>>({});
  const [selectedA, setSelectedA] = useState("");
  const [selectedB, setSelectedB] = useState("");
  const [comparing, setComparing] = useState(false);
  const [compareResult, setCompareResult] = useState<{ data: CompareData; source: "ai" | "fallback" } | null>(null);
  const [compareError, setCompareError] = useState("");
  
  const modeLabel = (mode: string) =>
    mode === "technical" ? t("modeTechnical") : mode === "hr" ? t("modeHr") : mode === "pressure" ? t("modePressure") : t("modeUnknown");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/interview-review", { credentials: "include", cache: "no-store" });
        const json = await res.json();
        if (!cancelled && json.success) {
          const list: SessionItem[] = json.data?.sessions ?? [];
          setSessions(list);
          if (list.length >= 2) {
            setSelectedA(list[1].id);
            setSelectedB(list[0].id);
          } else if (list.length === 1) {
            setSelectedB(list[0].id);
          }
        } else if (!cancelled) {
          setLoadError(t("loadFailed"));
        }
      } catch {
        if (!cancelled) setLoadError(t("loadFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [t]);

  const loadDetail = useCallback(
    async (id: string) => {
      if (details[id]) return;
      try {
        const res = await fetch(`/api/interview-review/${id}`, { credentials: "include", cache: "no-store" });
        const json = await res.json();
        if (json.success) {
          setDetails((prev) => ({ ...prev, [id]: json.data as SessionDetail }));
        }
      } catch {
        // 静默失败，允许重试
      }
    },
    [details]
  );

  const handleToggle = (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
    } else {
      setExpandedId(id);
      loadDetail(id);
    }
  };

  const handleCompare = async () => {
    if (!selectedA || !selectedB || selectedA === selectedB || comparing) return;
    setComparing(true);
    setCompareError("");
    setCompareResult(null);
    try {
      const res = await fetch("/api/interview-review/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionAId: selectedA, sessionBId: selectedB, locale }),
      });
      const json = await res.json();
      if (json.success) {
        setCompareResult(json.data as { data: CompareData; source: "ai" | "fallback" });
      } else {
        setCompareError(json.error || t("compareFailed"));
      }
    } catch {
      setCompareError(t("compareFailed"));
    } finally {
      setComparing(false);
    }
  };

  const renderDifference = (difference: number) => (
    <span className={"tabular-nums font-medium " + (difference > 0 ? "text-primary" : difference < 0 ? "text-destructive" : "text-muted-foreground")}>
      {difference > 0 ? "+" : ""}{difference}
    </span>
  );

  const sessionOptions = sessions.map((session) => (
    <option key={session.id} value={session.id}>
      {new Date(session.createdAt).toLocaleDateString(locale)}　{session.targetRole || modeLabel(session.mode)}{session.overallScore != null ? "　" + session.overallScore + " / 100" : ""}
    </option>
  ));
  const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-[13px] font-normal focus-visible:outline-2 focus-visible:outline-ring";

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className="workspace-page">
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />

        {loading ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">{t("loading")}</p>
        ) : loadError ? (
          <p role="alert" className="py-6 text-sm text-destructive">{loadError}</p>
        ) : sessions.length === 0 ? (
          <div className="workspace-empty">
            <h2>{t("empty")}</h2>
            <p>{t("emptyHint")}</p>
            <div className="workspace-empty-action">
              <Link href="/mock-interview" prefetch={false} className="workspace-primary-link">
                {t("startInterview")}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <section className="workspace-section" aria-labelledby="interview-compare-title">
              <div className="max-w-[800px]">
                <h2 id="interview-compare-title" className="text-[15px] font-semibold">{t("compareTitle")}</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("compareSubtitle")}</p>
                <form className="mt-4 space-y-3" aria-busy={comparing} onSubmit={(event) => {
                  event.preventDefault();
                  void handleCompare();
                }}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
                      {t("selectOld")}
                      <select value={selectedA} onChange={(event) => setSelectedA(event.target.value)} className={selectClass}>
                        <option value="">{t("selectOld")}</option>
                        {sessionOptions}
                      </select>
                    </label>
                    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
                      {t("selectNew")}
                      <select value={selectedB} onChange={(event) => setSelectedB(event.target.value)} className={selectClass}>
                        <option value="">{t("selectNew")}</option>
                        {sessionOptions}
                      </select>
                    </label>
                  </div>
                  <div className="workspace-controls">
                    <Button type="submit" disabled={comparing || !selectedA || !selectedB || selectedA === selectedB}>
                      {comparing && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                      {comparing ? t("comparing") : t("compareBtn")}
                    </Button>
                  </div>
                </form>

                {compareError && <p role="alert" className="mt-3 text-sm text-destructive">{compareError}</p>}

                {compareResult && (
                  <div className="mt-6 space-y-5 border-t border-border pt-5 text-sm leading-relaxed">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-[15px] font-semibold">{t("resultTitle")}</h3>
                      <span className="text-xs text-muted-foreground">
                        {compareResult.source === "ai" ? t("sourceAi") : t("sourceFallback")}
                      </span>
                    </div>
                    <p className="max-w-[74ch] whitespace-pre-wrap break-words">{compareResult.data.summary}</p>

                    <dl className="divide-y divide-border border-y border-border">
                      {([
                        ["improvedLabel", compareResult.data.improved],
                        ["regressedLabel", compareResult.data.regressed],
                        ["keptLabel", compareResult.data.kept],
                      ] as const).map(([label, items]) => (
                        <div key={label} className="grid gap-1 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
                          <dt className="font-medium">{t(label)}</dt>
                          <dd className="min-w-0 break-words text-muted-foreground">
                            {items.length > 0 ? (
                              <ul className="list-disc space-y-1 pl-4">
                                {items.map((item, index) => <li key={index}>{item}</li>)}
                              </ul>
                            ) : t("none")}
                          </dd>
                        </div>
                      ))}
                    </dl>

                    <section aria-labelledby="interview-compare-dimensions">
                      <h4 id="interview-compare-dimensions" className="mb-2 font-medium">{t("dimensionLabel")}</h4>
                      <dl className="flex flex-wrap gap-x-6 gap-y-2 text-[13px]">
                        {DIM_KEYS.map((key) => (
                          <div key={key} className="flex items-baseline gap-2">
                            <dt className="text-muted-foreground">{tDimensions(key)}</dt>
                            <dd>{renderDifference(compareResult.data.dimensionDiffs[key] ?? 0)}</dd>
                          </div>
                        ))}
                      </dl>
                    </section>

                    {compareResult.data.roundComparisons.length > 0 && (
                      <section aria-labelledby="interview-compare-rounds">
                        <h4 id="interview-compare-rounds" className="mb-2 font-medium">{t("roundCompareLabel")}</h4>
                        <ol className="divide-y divide-border border-y border-border">
                          {compareResult.data.roundComparisons.map((round, index) => (
                            <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 py-3">
                              <span className="text-xs tabular-nums text-muted-foreground">#{round.roundIndex}</span>
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <p className="min-w-0 break-words font-medium">{round.question}</p>
                                  <p className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                    {round.oldScore} → {round.newScore} ({renderDifference(round.newScore - round.oldScore)})
                                  </p>
                                </div>
                                <p className="break-words text-muted-foreground">{round.insight}</p>
                              </div>
                            </li>
                          ))}
                        </ol>
                      </section>
                    )}

                    {compareResult.data.advice.length > 0 && (
                      <section aria-labelledby="interview-compare-advice">
                        <h4 id="interview-compare-advice" className="mb-2 font-medium">{t("adviceLabel")}</h4>
                        <ul className="max-w-[74ch] list-disc space-y-1 break-words pl-4 text-muted-foreground">
                          {compareResult.data.advice.map((item, index) => <li key={index}>{item}</li>)}
                        </ul>
                      </section>
                    )}
                  </div>
                )}
              </div>
            </section>

            <section className="workspace-section" aria-labelledby="interview-session-list">
              <h2 id="interview-session-list" className="mb-3 text-[15px] font-semibold">{t("sessionsTitle")}</h2>
              <ul className="divide-y divide-border border-y border-border">
                {sessions.map((session) => {
                  const isExpanded = expandedId === session.id;
                  const detail = details[session.id];
                  const panelId = "interview-session-" + session.id;
                  return (
                    <li key={session.id}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-3 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
                        aria-expanded={isExpanded}
                        aria-controls={panelId}
                        onClick={() => handleToggle(session.id)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-medium">{session.targetRole || modeLabel(session.mode)}</span>
                          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                            {session.targetRole && <span>{modeLabel(session.mode)}</span>}
                            <time dateTime={session.createdAt}>{new Date(session.createdAt).toLocaleString(locale)}</time>
                            <span>{session.roundCount}{t("roundsLabel")}</span>
                            <span>{t("avgScoreLabel")} {session.avgRoundScore}</span>
                          </span>
                        </span>
                        {session.overallScore != null && (
                          <span className="shrink-0 text-sm font-medium tabular-nums">
                            {session.overallScore}<span className="text-xs font-normal text-muted-foreground"> / 100</span>
                          </span>
                        )}
                        {isExpanded ? <ChevronUp className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                      </button>

                      <div id={panelId} hidden={!isExpanded}>
                        {isExpanded && detail && (
                          <ol className="max-w-[800px] divide-y divide-border border-t border-border">
                            {detail.rounds.map((round) => (
                              <li key={round.roundIndex} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 py-4">
                                <span className="text-xs tabular-nums text-muted-foreground">#{round.roundIndex}</span>
                                <div className="space-y-3 text-sm leading-relaxed">
                                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <h3 className="min-w-0 break-words font-medium">{round.question}</h3>
                                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{round.score} / 100</span>
                                  </div>
                                  <dl className="space-y-3 break-words">
                                    {([
                                      ["myAnswerLabel", round.answer],
                                      ["aiFeedbackLabel", round.feedback],
                                      ["tipLabel", round.improvementTip],
                                    ] as const).map(([label, value]) => value && (
                                      <div key={label}>
                                        <dt className="mb-1 text-xs font-medium text-muted-foreground">{t(label)}</dt>
                                        <dd className="whitespace-pre-wrap">{value}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                </div>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
