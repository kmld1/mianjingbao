"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Download, Share2, Copy, Eye, UserCheck, TrendingUp, FileText, Dumbbell, User, Building2 } from "lucide-react";
import type { AnalysisResult } from "@/lib/types";
import { toPng } from "html-to-image";
import { useTranslations } from "next-intl";
import { getScoreColor } from "@/components/analysis/score-ring";
import { AVATAR_STYLE_CONFIGS } from "@/lib/avatar";
import { savePMFSignal } from "@/lib/growth";

export type CardType = "roast" | "personality" | "growth" | "review" | "weekly" | "interviewer" | "company";

interface ShareCardProps {
  result: AnalysisResult;
  jobType: string;
  cardType: CardType;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const CARD_TYPE_CONFIG: Record<CardType, { gradient: string; brandKey: string }> = {
  roast: { gradient: "linear-gradient(90deg, #b65f5f, #b5823b)", brandKey: "cardBrandRoast" },
  personality: { gradient: "linear-gradient(90deg, #4f5f8f, #7f8796)", brandKey: "cardBrandPersonality" },
  growth: { gradient: "linear-gradient(90deg, #4f8f6a, #7f8796)", brandKey: "cardBrandGrowth" },
  review: { gradient: "linear-gradient(90deg, #4f5f8f, #6f7fb0)", brandKey: "cardBrandReview" },
  weekly: { gradient: "linear-gradient(90deg, #b5823b, #7f8796)", brandKey: "cardBrandWeekly" },
  interviewer: { gradient: "linear-gradient(90deg, #4f5f8f, #7f8796)", brandKey: "cardBrandInterviewer" },
  company: { gradient: "linear-gradient(90deg, #4f5f8f, #4f8f6a)", brandKey: "cardBrandCompany" },
};

const PERSONALITY_EMOJI: Record<string, string> = {
  logical: "Logic",
  expressive: "Voice",
  anxious: "Calm",
  rote: "STAR",
  deep: "Depth",
  divergent: "Focus",
  packaged: "Story",
  project: "Case",
};

function getScoreLabelCN(score: number, t: (key: string) => string): string {
  if (score >= 90) return t("scoreExcellent");
  if (score >= 75) return t("scoreGood");
  if (score >= 60) return t("scoreAverage");
  return t("scoreNeedsWork");
}

function getRoastLine(score: number, t: (key: string) => string): string {
  if (score >= 90) return t("roastLine90");
  if (score >= 75) return t("roastLine75");
  if (score >= 60) return t("roastLine60");
  if (score >= 40) return t("roastLine40");
  return t("roastLine0");
}

function CardShell({
  children,
  cardType,
  brandLabel,
  cardRef,
}: {
  children: React.ReactNode;
  cardType: CardType;
  brandLabel: string;
  cardRef: React.RefObject<HTMLDivElement | null>;
}) {
  const t = useTranslations("share");
  const config = CARD_TYPE_CONFIG[cardType];
  return (
    <div
      ref={cardRef}
      style={{
        width: 375,
        height: 520,
        background: "#151719",
        color: "#eef1f4",
        padding: 0,
        borderRadius: 20,
        fontFamily: "system-ui, -apple-system, sans-serif",
        position: "relative",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          height: 4,
          background: config.gradient,
          borderRadius: "20px 20px 0 0",
          flexShrink: 0,
        }}
      />
      <div style={{ padding: "20px 24px 0", position: "relative", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 32,
              height: 32,
              background: config.gradient,
              borderRadius: 8,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 13,
              color: "white",
              fontWeight: 700,
              lineHeight: 1,
            }}
          >
            OS
          </div>
          <div>
            <p style={{ fontWeight: 700, fontSize: 16, letterSpacing: "-0.02em", color: "#f1f5f9" }}>
              {brandLabel}
            </p>
          </div>
        </div>
      </div>
      {children}
      <div style={{ marginTop: "auto", padding: "0 24px", position: "relative", flexShrink: 0 }}>
        <div
          style={{
            borderTop: "1px solid rgba(255,255,255,0.06)",
            paddingTop: 10,
            paddingBottom: 14,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span style={{ fontSize: 11, color: "#475569" }}>{brandLabel}</span>
          <span style={{ fontSize: 11, color: "#475569" }}>{new Date().toLocaleDateString()}</span>
        </div>
        <div style={{ textAlign: "center", paddingBottom: 12 }}>
          <span style={{ fontSize: 10, color: "#64748b", letterSpacing: "0.05em" }}>{t("footerReport")}</span>
        </div>
      </div>
      {typeof window !== "undefined" && (
        <div style={{ padding: "4px 24px 12px", textAlign: "center" }}>
          <p style={{ fontSize: 9, color: "#64748b" }}>
            {t("footerCoach")} | {window.location.host}
          </p>
        </div>
      )}
    </div>
  );
}

function RoastCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const roast = result.interviewerCritique?.roast || getRoastLine(result.overallScore, t);
  const lossPoints = result.interviewerCritique?.lossPoints || result.weaknesses.slice(0, 3);
  const improvements = result.interviewerCritique?.improvements || result.strengths.slice(0, 2);
  return (
    <CardShell cardType="roast" brandLabel={t("cardBrandRoast")} cardRef={cardRef}>
      <div style={{ padding: "24px 24px 0", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 13, fontWeight: 600, color: "#ef4444", marginBottom: 8 }}>
          {t("cardRoastTitle")}
        </p>
        <div
          style={{
            padding: "14px 16px",
            background: "rgba(239,68,68,0.06)",
            borderRadius: 12,
            border: "1px solid rgba(239,68,68,0.12)",
            marginBottom: 16,
          }}
        >
          <p style={{ fontSize: 18, fontWeight: 800, color: "#fca5a5", lineHeight: 1.5 }}>
            &ldquo;{roast}&rdquo;
          </p>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div style={{ padding: "10px 12px", background: "rgba(239,68,68,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#ef4444", fontWeight: 600, marginBottom: 6 }}>
              {t("cardLossPoints")}
            </p>
            {lossPoints.slice(0, 3).map((p, i) => (
              <p
                key={i}
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  lineHeight: 1.6,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                ✗ {p}
              </p>
            ))}
          </div>
          <div style={{ padding: "10px 12px", background: "rgba(16,185,129,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#10b981", fontWeight: 600, marginBottom: 6 }}>
              {t("cardImprovements")}
            </p>
            {improvements.slice(0, 2).map((p, i) => (
              <p
                key={i}
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  lineHeight: 1.6,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                ✓ {p}
              </p>
            ))}
          </div>
        </div>
      </div>
      <div style={{ padding: "16px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 48, fontWeight: 900, color: getScoreColor(result.overallScore), lineHeight: 1 }}>
          {result.overallScore}
          <span style={{ fontSize: 14, fontWeight: 600, color: "#64748b", marginLeft: 4 }}>
            {t("overallScoreLabel")}
          </span>
        </p>
      </div>
    </CardShell>
  );
}

function PersonalityCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const profile = result.personalityProfile;
  const emoji = PERSONALITY_EMOJI[result.personalityType || "logical"] || "🎯";
  const name = profile?.name || t("personalityBalanced");
  const desc = profile?.description || t("personalityBalancedDesc");
  const passProb = profile?.passProbability ?? 0;
  const fitRoles = profile?.bestFitRoles || [];
  const strengths = profile?.strengths || [];
  return (
    <CardShell cardType="personality" brandLabel={t("cardBrandPersonality")} cardRef={cardRef}>
      <div style={{ padding: "24px 24px 0", position: "relative", flexShrink: 0, textAlign: "center" }}>
        <p style={{ fontSize: 56, lineHeight: 1, marginBottom: 8 }}>{emoji}</p>
        <p style={{ fontSize: 24, fontWeight: 800, color: "#c4b5fd", letterSpacing: "-0.02em" }}>{name}</p>
        <p
          style={{
            fontSize: 13,
            color: "#94a3b8",
            marginTop: 6,
            lineHeight: 1.5,
            maxWidth: 280,
            marginLeft: "auto",
            marginRight: "auto",
          }}
        >
          {desc}
        </p>
      </div>
      <div style={{ padding: "16px 24px 0", position: "relative", flexShrink: 0 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            marginBottom: 12,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600, color: "#a78bfa" }}>{t("cardPassProb")}</span>
          <span style={{ fontSize: 28, fontWeight: 900, color: passProb >= 70 ? "#10b981" : passProb >= 40 ? "#6366f1" : "#f59e0b" }}>
            {passProb}%
          </span>
        </div>
        <div style={{ height: 6, background: "rgba(255,255,255,0.06)", borderRadius: 3, overflow: "hidden" }}>
          <div
            style={{
              height: "100%",
              width: `${passProb}%`,
              background: passProb >= 70 ? "linear-gradient(90deg, #10b981, #34d399)" : passProb >= 40 ? "linear-gradient(90deg, #6366f1, #818cf8)" : "linear-gradient(90deg, #f59e0b, #fbbf24)",
              borderRadius: 3,
            }}
          />
        </div>
      </div>
      <div style={{ padding: "12px 24px 0", position: "relative", flexShrink: 0 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div style={{ padding: "10px 12px", background: "rgba(139,92,246,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#a78bfa", fontWeight: 600, marginBottom: 4 }}>
              {t("coreTraits")}
            </p>
            {strengths.slice(0, 2).map((s, i) => (
              <p
                key={i}
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  lineHeight: 1.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                ✓ {s}
              </p>
            ))}
          </div>
          <div style={{ padding: "10px 12px", background: "rgba(139,92,246,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#a78bfa", fontWeight: 600, marginBottom: 4 }}>
              {t("cardFitRoles")}
            </p>
            {fitRoles.slice(0, 2).map((r, i) => (
              <p
                key={i}
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  lineHeight: 1.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                · {r}
              </p>
            ))}
          </div>
        </div>
      </div>
    </CardShell>
  );
}

function GrowthCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const dims = result.dimensions;
  const dimKeys = dims ? Object.keys(dims) : [];
  const dimValues = dims ? Object.values(dims) : [];
  const maxDim = Math.max(...dimValues, 1);
  const trendForecast = result.trendForecast;
  const riskAlerts = trendForecast?.riskAlerts || [];
  return (
    <CardShell cardType="growth" brandLabel={t("cardBrandGrowth")} cardRef={cardRef}>
      <div style={{ padding: "20px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 18, fontWeight: 800, color: "#34d399", letterSpacing: "-0.02em" }}>
          {t("growthTitleCard")}
        </p>
        <p style={{ fontSize: 56, fontWeight: 900, color: getScoreColor(result.overallScore), lineHeight: 1, marginTop: 8 }}>
          {result.overallScore}
          <span style={{ fontSize: 14, fontWeight: 600, color: "#64748b", marginLeft: 4 }}>
            {t("overallScoreLabel")}
          </span>
        </p>
      </div>
      {dims && (
        <div style={{ padding: "16px 24px 0", position: "relative", flexShrink: 0 }}>
          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              justifyContent: "center",
              gap: 8,
              height: 56,
            }}
          >
            {dimKeys.map((key, i) => {
              const value = dimValues[i];
              const height = Math.max(8, (value / maxDim) * 48);
              const barColor = getScoreColor(value);
              return (
                <div
                  key={key}
                  style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}
                >
                  <div
                    style={{
                      width: 20,
                      height,
                      background: `${barColor}25`,
                      borderRadius: 4,
                      position: "relative",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        bottom: 0,
                        left: 0,
                        right: 0,
                        height: "100%",
                        background: `linear-gradient(to top, ${barColor}90, ${barColor}40)`,
                        borderRadius: 4,
                      }}
                    />
                  </div>
                  <span style={{ fontSize: 9, color: "#475569", fontWeight: 500 }}>
                    {key.slice(0, 3).toUpperCase()}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div style={{ padding: "12px 24px 0", position: "relative", flexShrink: 0 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div style={{ padding: "10px 12px", background: "rgba(16,185,129,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#10b981", fontWeight: 600, marginBottom: 4 }}>
              {t("cardShortTerm")}
            </p>
            <p
              style={{
                fontSize: 11,
                color: "#94a3b8",
                lineHeight: 1.5,
                overflow: "hidden",
                textOverflow: "ellipsis",
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
              }}
            >
              {trendForecast?.shortTerm30d || result.summary}
            </p>
          </div>
          <div style={{ padding: "10px 12px", background: "rgba(245,158,11,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#f59e0b", fontWeight: 600, marginBottom: 4 }}>
              {t("cardRiskAlerts")}
            </p>
            {riskAlerts.length > 0
              ? riskAlerts.slice(0, 2).map((a, i) => (
                  <p
                    key={i}
                    style={{
                      fontSize: 11,
                      color: "#94a3b8",
                      lineHeight: 1.5,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    ! {a}
                  </p>
                ))
              : result.weaknesses.slice(0, 2).map((w, i) => (
                  <p
                    key={i}
                    style={{
                      fontSize: 11,
                      color: "#94a3b8",
                      lineHeight: 1.5,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    ↑ {w}
                  </p>
                ))}
          </div>
        </div>
      </div>
    </CardShell>
  );
}

function ReviewCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const scoreColor = getScoreColor(result.overallScore);
  const dimKeys = result.dimensions ? Object.keys(result.dimensions) : [];
  const dimValues = result.dimensions ? Object.values(result.dimensions) : [];
  const maxDim = Math.max(...dimValues, 1);
  return (
    <CardShell cardType="review" brandLabel={t("cardBrandReview")} cardRef={cardRef}>
      <div style={{ padding: "24px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 72, fontWeight: 900, color: scoreColor, lineHeight: 1, letterSpacing: "-0.05em" }}>
          {result.overallScore}
        </p>
        <div
          style={{
            display: "inline-block",
            marginTop: 8,
            padding: "3px 10px",
            borderRadius: 100,
            background: `${scoreColor}18`,
            border: `1px solid ${scoreColor}30`,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600, color: scoreColor }}>
            {getScoreLabelCN(result.overallScore, t)}
          </span>
        </div>
        <p
          style={{
            fontSize: 13,
            color: "#94a3b8",
            marginTop: 10,
            lineHeight: 1.5,
            maxWidth: 280,
            marginLeft: "auto",
            marginRight: "auto",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {result.summary}
        </p>
      </div>
      {result.dimensions && (
        <div style={{ padding: "20px 24px 0", position: "relative", flexShrink: 0 }}>
          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              justifyContent: "center",
              gap: 8,
              height: 56,
            }}
          >
            {dimKeys.map((key, i) => {
              const value = dimValues[i];
              const height = Math.max(8, (value / maxDim) * 48);
              const barColor = getScoreColor(value);
              return (
                <div
                  key={key}
                  style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}
                >
                  <div
                    style={{
                      width: 20,
                      height,
                      background: `${barColor}25`,
                      borderRadius: 4,
                      position: "relative",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        bottom: 0,
                        left: 0,
                        right: 0,
                        height: "100%",
                        background: `linear-gradient(to top, ${barColor}90, ${barColor}40)`,
                        borderRadius: 4,
                      }}
                    />
                  </div>
                  <span style={{ fontSize: 9, color: "#475569", fontWeight: 500 }}>
                    {key.slice(0, 3).toUpperCase()}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div style={{ padding: "16px 24px 0", position: "relative", flexShrink: 0 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div style={{ padding: "10px 12px", background: "rgba(16,185,129,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#10b981", fontWeight: 600, marginBottom: 4 }}>
              {t("advantages")}
            </p>
            {result.strengths.slice(0, 2).map((str, i) => (
              <p
                key={i}
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  lineHeight: 1.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                ✓ {str}
              </p>
            ))}
          </div>
          <div style={{ padding: "10px 12px", background: "rgba(245,158,11,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#f59e0b", fontWeight: 600, marginBottom: 4 }}>
              {t("toImprove")}
            </p>
            {result.weaknesses.slice(0, 2).map((w, i) => (
              <p
                key={i}
                style={{
                  fontSize: 11,
                  color: "#94a3b8",
                  lineHeight: 1.5,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                ↑ {w}
              </p>
            ))}
          </div>
        </div>
      </div>
    </CardShell>
  );
}

function WeeklyCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const dims = result.dimensions;
  const dimEntries = dims ? Object.entries(dims) : [];
  const sorted = [...dimEntries].sort((a, b) => b[1] - a[1]);
  const improvedDims = sorted.slice(0, 3);
  const drillCount = result.drillPlan?.length || 0;
  const trainingPlan = result.trainingPlan;
  return (
    <CardShell cardType="weekly" brandLabel={t("cardBrandWeekly")} cardRef={cardRef}>
      <div style={{ padding: "24px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 18, fontWeight: 800, color: "#fbbf24", letterSpacing: "-0.02em" }}>
          {t("weeklyTitle")}
        </p>
        <div style={{ display: "flex", justifyContent: "center", gap: 24, marginTop: 16 }}>
          <div>
            <p style={{ fontSize: 40, fontWeight: 900, color: "#fbbf24", lineHeight: 1 }}>{drillCount}</p>
            <p style={{ fontSize: 12, color: "#94a3b8", marginTop: 4 }}>{t("weeklyDrillCount")}</p>
          </div>
          <div>
            <p style={{ fontSize: 40, fontWeight: 900, color: getScoreColor(result.overallScore), lineHeight: 1 }}>
              {result.overallScore}
            </p>
            <p style={{ fontSize: 12, color: "#94a3b8", marginTop: 4 }}>{t("overallScoreLabel")}</p>
          </div>
        </div>
      </div>
      {improvedDims.length > 0 && (
        <div style={{ padding: "16px 24px 0", position: "relative", flexShrink: 0 }}>
          <p style={{ fontSize: 12, fontWeight: 600, color: "#fbbf24", marginBottom: 8 }}>
            {t("weeklyImprovedDims")}
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            {improvedDims.map(([key, value]) => (
              <div
                key={key}
                style={{
                  flex: 1,
                  padding: "10px 8px",
                  background: "rgba(245,158,11,0.04)",
                  borderRadius: 10,
                  textAlign: "center",
                }}
              >
                <p style={{ fontSize: 20, fontWeight: 800, color: getScoreColor(value), lineHeight: 1 }}>
                  {value}
                </p>
                <p style={{ fontSize: 10, color: "#64748b", marginTop: 4, fontWeight: 500 }}>
                  {key.slice(0, 3).toUpperCase()}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
      {trainingPlan && (
        <div style={{ padding: "12px 24px 0", position: "relative", flexShrink: 0 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ padding: "10px 12px", background: "rgba(245,158,11,0.04)", borderRadius: 10 }}>
              <p style={{ fontSize: 11, color: "#fbbf24", fontWeight: 600, marginBottom: 2 }}>
                {t("weeklyPreScore")}
              </p>
              <p style={{ fontSize: 24, fontWeight: 800, color: "#f59e0b", lineHeight: 1 }}>
                {trainingPlan.preTestScore}
              </p>
            </div>
            <div style={{ padding: "10px 12px", background: "rgba(16,185,129,0.04)", borderRadius: 10 }}>
              <p style={{ fontSize: 11, color: "#10b981", fontWeight: 600, marginBottom: 2 }}>
                {t("weeklyTargetScore")}
              </p>
              <p style={{ fontSize: 24, fontWeight: 800, color: "#10b981", lineHeight: 1 }}>
                {trainingPlan.targetScore}
              </p>
            </div>
          </div>
        </div>
      )}
      <div style={{ padding: "12px 24px 0", position: "relative", flexShrink: 0 }}>
        <p
          style={{
            fontSize: 12,
            color: "#94a3b8",
            lineHeight: 1.5,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            textAlign: "center",
          }}
        >
          {result.summary}
        </p>
      </div>
    </CardShell>
  );
}

function InterviewerCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const avatarType = result.avatarType || "big_tech";
  const config = AVATAR_STYLE_CONFIGS[avatarType];
  const feedback = result.avatarFeedback;

  return (
    <CardShell cardType="interviewer" brandLabel={t("cardBrandInterviewer")} cardRef={cardRef}>
      <div style={{ padding: "24px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <div style={{
          width: 64, height: 64, borderRadius: "50%",
          background: `${config.colorPrimary}15`,
          border: `2px solid ${config.colorPrimary}30`,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 28, margin: "0 auto 12px",
        }}>
          {config.iconEmoji}
        </div>
        <p style={{ fontSize: 20, fontWeight: 800, color: "#c4b5fd", letterSpacing: "-0.02em" }}>
          {config.name}
        </p>
        <p style={{ fontSize: 13, color: "#94a3b8", marginTop: 4 }}>{config.title}</p>
      </div>
      <div style={{ padding: "16px 24px 0", position: "relative", flexShrink: 0 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div style={{ padding: "10px 12px", background: "rgba(16,185,129,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#10b981", fontWeight: 600, marginBottom: 4 }}>
              {t("bestStyle")}
            </p>
            <p style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.5 }}>
              {feedback?.bestPerformanceStyle || "—"}
            </p>
          </div>
          <div style={{ padding: "10px 12px", background: "rgba(239,68,68,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#ef4444", fontWeight: 600, marginBottom: 4 }}>
              {t("worstStyle")}
            </p>
            <p style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.5 }}>
              {feedback?.worstPerformanceStyle || "—"}
            </p>
          </div>
        </div>
      </div>
      {feedback && (
        <div style={{ padding: "12px 24px 0", position: "relative", flexShrink: 0 }}>
          <div style={{ padding: "10px 12px", background: "rgba(99,102,241,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#6366f1", fontWeight: 600, marginBottom: 4 }}>
              {t("interviewerComment")}
            </p>
            <p style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.5 }}>
              {feedback.interviewerSummary}
            </p>
          </div>
        </div>
      )}
      <div style={{ padding: "12px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 48, fontWeight: 900, color: getScoreColor(result.overallScore), lineHeight: 1 }}>
          {result.overallScore}
          <span style={{ fontSize: 14, fontWeight: 600, color: "#64748b", marginLeft: 4 }}>
            {t("overallScoreLabel")}
          </span>
        </p>
      </div>
    </CardShell>
  );
}

function CompanyCard({
  result,
  cardRef,
  t,
}: {
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}) {
  const profile = result.companyProfile;
  return (
    <CardShell cardType="company" brandLabel={t("cardBrandCompany")} cardRef={cardRef}>
      <div style={{ padding: "24px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 20, fontWeight: 800, color: "#818cf8", letterSpacing: "-0.02em" }}>
          {profile?.styleType || t("companyStyleDefault")}
        </p>
        <p style={{ fontSize: 13, color: "#94a3b8", marginTop: 4 }}>{t("interviewStyleSim")}</p>
      </div>
      {profile && (
        <div style={{ padding: "16px 24px 0", position: "relative", flexShrink: 0 }}>
          <div style={{ padding: "10px 12px", background: "rgba(99,102,241,0.04)", borderRadius: 10 }}>
            <p style={{ fontSize: 11, color: "#6366f1", fontWeight: 600, marginBottom: 4 }}>{t("followUpStyle")}</p>
            <p style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.5 }}>{profile.followUpStyle}</p>
          </div>
        </div>
      )}
      <div style={{ padding: "12px 24px 0", textAlign: "center", position: "relative", flexShrink: 0 }}>
        <p style={{ fontSize: 48, fontWeight: 900, color: getScoreColor(result.overallScore), lineHeight: 1 }}>
          {result.overallScore}
          <span style={{ fontSize: 14, fontWeight: 600, color: "#64748b", marginLeft: 4 }}>{t("overallScoreLabel")}</span>
        </p>
      </div>
    </CardShell>
  );
}

const CARD_RENDERERS: Record<CardType, React.FC<{
  result: AnalysisResult;
  cardRef: React.RefObject<HTMLDivElement | null>;
  t: (key: string) => string;
}>> = {
  roast: RoastCard,
  personality: PersonalityCard,
  growth: GrowthCard,
  review: ReviewCard,
  weekly: WeeklyCard,
  interviewer: InterviewerCard,
  company: CompanyCard,
};

export function ShareCard({ result, cardType, open, onOpenChange }: ShareCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [generating, setGenerating] = useState(false);
  const t = useTranslations("share");
  const tApp = useTranslations("app");

  async function handleDownload() {
    if (!cardRef.current) return;
    setGenerating(true);
    try {
      const dataUrl = await toPng(cardRef.current, {
        backgroundColor: "#09090b",
        pixelRatio: 2,
      });
      const link = document.createElement("a");
      link.download = `${tApp("title")}-${cardType}-${result.overallScore}.png`;
      link.href = dataUrl;
      link.click();
      savePMFSignal({ ts: new Date().getTime(), type: "referral", detail: `share_card_${cardType}` });
    } catch (err) {
      console.error("Generate share card failed:", err);
    } finally {
      setGenerating(false);
    }
  }

  async function handleCopyImage() {
    if (!cardRef.current) return;
    setGenerating(true);
    try {
      const dataUrl = await toPng(cardRef.current, {
        backgroundColor: "#09090b",
        pixelRatio: 2,
      });
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      savePMFSignal({ ts: new Date().getTime(), type: "referral", detail: `share_card_${cardType}` });
    } catch {
      try {
        const text = generateCopyText();
        await navigator.clipboard.writeText(text);
      } catch {}
    } finally {
      setGenerating(false);
    }
  }

  async function handleCopyText() {
    try {
      const text = generateCopyText();
      await navigator.clipboard.writeText(text);
      savePMFSignal({ ts: new Date().getTime(), type: "referral", detail: `share_card_${cardType}` });
    } catch {}
  }

  function generateCopyText(): string {
    const lines: string[] = [];
    const refCode = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("ref") : "";
    const refSuffix = refCode ? `\n${t("refCode")} ${refCode}` : "";
    switch (cardType) {
      case "roast": {
        const roast = result.interviewerCritique?.roast || getRoastLine(result.overallScore, t);
        lines.push(`【${t("cardBrandRoast")}】`);
        lines.push(`${t("cardRoastTitle")}: "${roast}"`);
        lines.push(`${t("cardLossPoints")}: ${(result.interviewerCritique?.lossPoints || result.weaknesses).slice(0, 3).join("、")}`);
        lines.push(`${t("overallScoreLabel")}: ${result.overallScore}`);
        break;
      }
      case "personality": {
        const name = result.personalityProfile?.name || t("personalityBalanced");
        lines.push(`【${t("cardBrandPersonality")}】`);
        lines.push(`${t("cardPersonality8")}: ${name}`);
        lines.push(`${t("cardPassProb")}: ${result.personalityProfile?.passProbability ?? 0}%`);
        if (result.personalityProfile?.bestFitRoles.length) {
          lines.push(`${t("cardFitRoles")}: ${result.personalityProfile.bestFitRoles.join("、")}`);
        }
        break;
      }
      case "growth": {
        lines.push(`【${t("cardBrandGrowth")}】`);
        lines.push(`${t("overallScoreLabel")}: ${result.overallScore}`);
        if (result.trendForecast?.shortTerm30d) {
          lines.push(`${t("cardShortTerm")}: ${result.trendForecast.shortTerm30d}`);
        }
        break;
      }
      case "review": {
        lines.push(`【${t("cardBrandReview")}】`);
        lines.push(`${t("overallScoreLabel")}: ${result.overallScore}`);
        lines.push(result.summary);
        lines.push(`${t("advantages")}: ${result.strengths.slice(0, 2).join("、")}`);
        lines.push(`${t("toImprove")}: ${result.weaknesses.slice(0, 2).join("、")}`);
        break;
      }
      case "weekly": {
        lines.push(`【${t("cardBrandWeekly")}】`);
        lines.push(`${t("weeklyDrillCount")}: ${result.drillPlan?.length || 0}`);
        lines.push(`${t("overallScoreLabel")}: ${result.overallScore}`);
        break;
      }
      case "interviewer": {
        const avatarType = result.avatarType || "big_tech";
        const config = AVATAR_STYLE_CONFIGS[avatarType];
        lines.push(`【${t("cardBrandInterviewer")}】`);
        lines.push(`${t("interviewerCard")}: ${config.name} (${config.title})`);
        if (result.avatarFeedback) {
          lines.push(`${t("bestStyle")}: ${result.avatarFeedback.bestPerformanceStyle}`);
          lines.push(`${t("worstStyle")}: ${result.avatarFeedback.worstPerformanceStyle}`);
          lines.push(result.avatarFeedback.interviewerSummary);
        }
        lines.push(`${t("overallScoreLabel")}: ${result.overallScore}`);
        break;
      }
      case "company": {
        lines.push(`【${t("cardBrandCompany")}】`);
        if (result.companyProfile) {
          lines.push(`${t("styleLabel")} ${result.companyProfile.styleType}`);
          lines.push(`${t("followUpLabel")} ${result.companyProfile.followUpStyle}`);
        }
        lines.push(`${t("overallScoreLabel")}: ${result.overallScore}`);
        break;
      }
    }
    lines.push(`— ${tApp("title")}`);
    return lines.join("\n") + refSuffix;
  }

  const CardRenderer = CARD_RENDERERS[cardType];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("shareTitle")}</DialogTitle>
        </DialogHeader>
        <CardRenderer result={result} cardRef={cardRef} t={t} />
        <div className="flex gap-3 mt-4">
          <Button onClick={handleDownload} disabled={generating} className="flex-1 gap-2 rounded-xl">
            <Download className="w-4 h-4" />
            {t("downloadImage")}
          </Button>
          <Button onClick={handleCopyImage} disabled={generating} variant="outline" className="flex-1 gap-2 rounded-xl">
            <Share2 className="w-4 h-4" />
            {t("copyImage")}
          </Button>
          <Button onClick={handleCopyText} variant="outline" className="gap-2 rounded-xl">
            <Copy className="w-4 h-4" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ShareCardSelector({
  result,
  jobType,
}: {
  result: AnalysisResult;
  jobType: string;
}) {
  const [selectedType, setSelectedType] = useState<CardType | null>(null);
  const t = useTranslations("share");

  const cardOptions: { type: CardType; icon: React.ReactNode; labelKey: string }[] = [
    { type: "roast", icon: <Eye className="w-3.5 h-3.5" />, labelKey: "roastCard" },
    { type: "personality", icon: <UserCheck className="w-3.5 h-3.5" />, labelKey: "personalityCard" },
    { type: "growth", icon: <TrendingUp className="w-3.5 h-3.5" />, labelKey: "growthCard" },
    { type: "review", icon: <FileText className="w-3.5 h-3.5" />, labelKey: "reviewCard" },
    { type: "weekly", icon: <Dumbbell className="w-3.5 h-3.5" />, labelKey: "weeklyCard" },
    { type: "interviewer", icon: <User className="w-3.5 h-3.5" />, labelKey: "interviewerCard" },
    { type: "company", icon: <Building2 className="w-3.5 h-3.5" />, labelKey: "companyCard" },
  ];

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5 rounded-xl"
        onClick={() => setSelectedType("review")}
      >
        <Share2 className="w-3.5 h-3.5" />
        {t("share")}
      </Button>
      {selectedType && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-background border border-border rounded-2xl max-w-md w-full max-h-[calc(100vh-2rem)] overflow-y-auto p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-sm">{t("shareTitle")}</h3>
              <Button variant="ghost" size="sm" onClick={() => setSelectedType(null)} className="text-xs">
                {t("close")}
              </Button>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-7 gap-2 mb-4">
              {cardOptions.map((opt) => (
                <button
                  key={opt.type}
                  onClick={() => setSelectedType(opt.type)}
                  className={`flex flex-col items-center gap-1.5 p-2 rounded-xl transition-colors ${
                    selectedType === opt.type
                      ? "bg-primary/10 text-primary"
                      : "hover:bg-muted/50 text-muted-foreground"
                  }`}
                >
                  {opt.icon}
                  <span className="text-[10px] font-medium leading-tight text-center break-words">
                    {t(opt.labelKey)}
                  </span>
                </button>
              ))}
            </div>
            {selectedType && (
              <ShareCard
                result={result}
                jobType={jobType}
                cardType={selectedType}
                open={true}
                onOpenChange={(open) => { if (!open) setSelectedType(null); }}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}
