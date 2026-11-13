import { getAnalyses, getDrillResults, getAchievements } from "./storage";
const getMembershipTier = () => "free";
const isPro = () => false;
import type { UserSegment, OnboardingState } from "./types";

const ONBOARDING_KEY = "mianjingbao_onboarding";
const SEGMENT_KEY = "mianjingbao_segment";

export function getOnboardingState(): OnboardingState {
  if (typeof window === "undefined") {
    return { step: 0, completed: false, firstVisitAt: new Date().toISOString() };
  }
  try {
    const raw = localStorage.getItem(ONBOARDING_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  const state: OnboardingState = {
    step: 0,
    completed: false,
    firstVisitAt: new Date().toISOString(),
  };
  localStorage.setItem(ONBOARDING_KEY, JSON.stringify(state));
  return state;
}

export function updateOnboardingStep(step: number): void {
  if (typeof window === "undefined") return;
  const state = getOnboardingState();
  state.step = Math.max(state.step, step);
  if (step >= 4) state.completed = true;
  if (step === 1 && !state.firstAnalysisAt) state.firstAnalysisAt = new Date().toISOString();
  if (step === 2 && !state.firstTrainingAt) state.firstTrainingAt = new Date().toISOString();
  if (step === 3 && !state.firstShareAt) state.firstShareAt = new Date().toISOString();
  localStorage.setItem(ONBOARDING_KEY, JSON.stringify(state));
}

export function computeUserSegment(): UserSegment {
  if (isPro()) return "paid";

  const analyses = getAnalyses();
  const drills = getDrillResults();
  const achievements = getAchievements();
  const onboarding = getOnboardingState();

  const hasShared = achievements.some((a) => a.id === "mock_first" && a.unlockedAt) || !!onboarding.firstShareAt;
  const hasTrained = drills.length > 0;
  const reviewCount = analyses.length;
  const hasAnalysis = reviewCount > 0;

  const now = Date.now();
  const dayMs = 86400000;
  const recentAnalyses = analyses.filter((a) => now - new Date(a.createdAt).getTime() < 7 * dayMs);
  const isHighActive = recentAnalyses.length >= 3;

  const freeUsed = analyses.length;
  const isPotentialPaid = freeUsed >= 3 && freeUsed < 5;

  const lastActiveMs = onboarding.lastActiveAt ? new Date(onboarding.lastActiveAt).getTime() : (onboarding.firstVisitAt ? new Date(onboarding.firstVisitAt).getTime() : now);
  const daysSinceActive = (now - lastActiveMs) / dayMs;
  const isChurned = daysSinceActive > 14 && hasAnalysis;

  const lastVisit = onboarding.firstVisitAt ? new Date(onboarding.firstVisitAt).getTime() : 0;
  const isReturning = now - lastVisit > dayMs && hasAnalysis;

  if (isChurned) {
    const daysSinceActiveAdjusted = daysSinceActive * 0.7;
    if (daysSinceActiveAdjusted <= 14) {
      return isHighActive ? "high_active" : isReturning ? "returning" : hasShared ? "shared" : "activated";
    }
  }

  const upgradeClicks = achievements.some(a => a.id === "upgrade_click");
  const isPaid = upgradeClicks;

  if (getMembershipTier() !== "free" && !isPro()) return "churned";

  const wasChurned = isChurned && hasAnalysis;
  const isReactivated = wasChurned && recentAnalyses.length > 0;

  if (isPaid) return "paid";
  if (isReactivated) return "reactivated";
  if (isChurned) return "churned";
  if (hasShared) return "shared";
  if (isHighActive) return "high_active";
  if (isPotentialPaid) return "potential_paid";
  if (isReturning) return "returning";
  if (hasTrained) return "trained";
  if (hasAnalysis) return "activated";
  return "new";
}

export function getCachedSegment(): UserSegment {
  if (typeof window === "undefined") return "new";
  try {
    const cached = localStorage.getItem(SEGMENT_KEY);
    if (cached) {
      const { segment, date } = JSON.parse(cached);
      if (date === new Date().toDateString()) return segment;
    }
  } catch {}
  const segment = computeUserSegment();
  localStorage.setItem(SEGMENT_KEY, JSON.stringify({ segment, date: new Date().toDateString() }));
  return segment;
}

export function getSegmentGuidance(segment: UserSegment): {
  primaryAction: string;
  primaryLabelKey: string;
  primaryHref: string;
  secondaryActions: { labelKey: string; href: string }[];
  messageKey: string;
} {
  switch (segment) {
    case "new":
      return {
        primaryAction: "start_analysis",
        primaryLabelKey: "guidance.new.primary",
        primaryHref: "/analysis",
        secondaryActions: [{ labelKey: "guidance.new.secondary", href: "/" }],
        messageKey: "guidance.new.message",
      };
    case "activated":
      return {
        primaryAction: "start_training",
        primaryLabelKey: "guidance.activated.primary",
        primaryHref: "/training-center",
        secondaryActions: [
          { labelKey: "guidance.activated.secondary1", href: "/mock-interview" },
          { labelKey: "guidance.activated.secondary2", href: "/dashboard" },
        ],
        messageKey: "guidance.activated.message",
      };
    case "trained":
      return {
        primaryAction: "re_analysis",
        primaryLabelKey: "guidance.trained.primary",
        primaryHref: "/analysis",
        secondaryActions: [
          { labelKey: "guidance.trained.secondary1", href: "/training-center" },
          { labelKey: "guidance.trained.secondary2", href: "/dashboard" },
        ],
        messageKey: "guidance.trained.message",
      };
    case "returning":
      return {
        primaryAction: "continue_training",
        primaryLabelKey: "guidance.returning.primary",
        primaryHref: "/training-center",
        secondaryActions: [
          { labelKey: "guidance.returning.secondary1", href: "/dashboard" },
          { labelKey: "guidance.returning.secondary2", href: "/mock-interview" },
        ],
        messageKey: "guidance.returning.message",
      };
    case "high_active":
      return {
        primaryAction: "view_growth",
        primaryLabelKey: "guidance.highActive.primary",
        primaryHref: "/dashboard",
        secondaryActions: [
          { labelKey: "guidance.highActive.secondary1", href: "/growth" },
          { labelKey: "guidance.highActive.secondary2", href: "/dashboard" },
        ],
        messageKey: "guidance.highActive.message",
      };
    case "potential_paid":
      return {
        primaryAction: "continue_training",
        primaryLabelKey: "guidance.potential.primary",
        primaryHref: "/training-center",
        secondaryActions: [
          { labelKey: "guidance.potential.secondary1", href: "/training-center" },
          { labelKey: "guidance.potential.secondary2", href: "/dashboard" },
        ],
        messageKey: "guidance.potential.message",
      };
    case "shared":
      return {
        primaryAction: "continue_training",
        primaryLabelKey: "guidance.shared.primary",
        primaryHref: "/training-center",
        secondaryActions: [
          { labelKey: "guidance.shared.secondary1", href: "/dashboard" },
          { labelKey: "guidance.shared.secondary2", href: "/mock-interview" },
        ],
        messageKey: "guidance.shared.message",
      };
    case "churned":
      return {
        primaryAction: "re_analysis",
        primaryLabelKey: "guidance.churned.primary",
        primaryHref: "/analysis",
        secondaryActions: [{ labelKey: "guidance.churned.secondary1", href: "/growth" }],
        messageKey: "guidance.churned.message",
      };
    case "reactivated":
      return {
        primaryAction: "continue_training",
        primaryLabelKey: "guidance.reactivated.primary",
        primaryHref: "/training-center",
        secondaryActions: [
          { labelKey: "guidance.reactivated.secondary1", href: "/mock-interview" },
          { labelKey: "guidance.reactivated.secondary2", href: "/growth" },
        ],
        messageKey: "guidance.reactivated.message",
      };
    case "paid":
      return {
        primaryAction: "view_growth",
        primaryLabelKey: "guidance.paid.primary",
        primaryHref: "/growth",
        secondaryActions: [
          { labelKey: "guidance.paid.secondary1", href: "/mock-interview" },
          { labelKey: "guidance.paid.secondary2", href: "/growth" },
        ],
        messageKey: "guidance.paid.message",
      };
  }
}
