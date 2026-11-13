type EventName =
  | "page_view"
  | "page_leave"
  | "click_cta"
  | "start_input"
  | "submit_analysis"
  | "view_result"
  | "click_training"
  | "click_reanalyze"
  | "click_copy"
  | "click_export"
  | "click_save"
  | "view_history"
  | "click_mock_interview"
  | "click_share"
  | "click_upgrade"
  | "click_close_upgrade"
  | "return_visit"
  | "submit_feedback"
  | "dashboard_trend_range"
  | "dashboard_share_card"
  | "complete_task"
  | "daily_checkin"
  | "nudge_shown"
  | "nudge_dismissed"
  | "nudge_clicked"
  | "share_card_created"
  | "training_center_visit"
  | "growth_dashboard_visit"
  | "click_invite"
  | "click_share_link"
  | "view_invite_page"
  | "view_task_center"
  | "view_upgrade_page"
  | "dismiss_paywall"
  | "dismiss_reminder"
  | "click_reminder_cta"
  | "activation_step"
  | "referral_land"
  | "pmf_signal"
  | "churn_detected"
  | "reactivation"
  | "ab_test_assigned"
  | "pricing_experiment"
  | "channel_detected"
  | "upgrade_view"
  | "upgrade_click"
  | "checkout_start"
  | "payment_success"
  | "payment_fail"
  | "payment_cancel"
  | "subscription_active"
  | "subscription_expired"
  | "churn_risk"
  | "membership_view"
  | "entitlement_view"
  | "renewal_reminder_shown"
  | "renewal_click"
  | "onboarding_step_complete"
  | "paid_task_complete"
  | "subscription_cancel"
  | "churn_risk_detected"
  | "pwa_install_prompt_shown"
  | "pwa_install_prompt_shown_ios"
  | "pwa_install_accepted"
  | "pwa_install_dismissed"
  | "pwa_install_prompt_dismissed"
  | "login_prompt_shown"
  | "login_view"
  | "login_start"
  | "login_success"
  | "login_fail"
  | "login_cancel"
  | "logout"
  | "register_success"
  | "link_provider"
  | "unlink_provider"
  | "anonymous_upgrade"
  | "login_prompt_shown"
  | "login_prompt_dismissed"
  | "sync_start"
  | "sync_success"
  | "sync_fail"
  | "quota_action_consumed"
  | "quota_action_blocked"
  | "advanced_feature_consumed"
  | "advanced_feature_blocked"
  | "paywall_shown"
  | "paywall_dismissed"
  | "paywall_upgrade_clicked"
  | "quota_rule_viewed"
  | "pricing_plan_viewed"
  | "pricing_plan_selected"
  | "click_interview_sprint"
  | "sprint_page_view"
  | "sprint_form_start"
  | "sprint_generate_click"
  | "sprint_generate_success"
  | "sprint_generate_failed"
  | "sprint_question_train_click"
  | "sprint_save_to_plan"
  | "sprint_upgrade_click"
  | "sprint_mock_interview_start"
  | "role_task_page_view"
  | "role_task_start"
  | "role_task_submit"
  | "role_task_followup_answer"
  | "role_task_score_generated"
  | "role_task_evidence_card_saved"
  | "role_task_upgrade_click"
  | "outcomes_page_view"
  | "outcomes_submit_click"
  | "outcomes_submit_success"
  | "outcomes_submit_failed"
  | "outcomes_save_to_growth"
  | "outcomes_add_to_plan"
  | "outcomes_upgrade_click"
  | "outcomes_start_training"
  | "outcomes_progress_page_view"
  | "outcomes_delete_click";

interface TrackEvent {
  event: EventName;
  ts: number;
  meta?: Record<string, string | number>;
}

const STORAGE_KEY = "mianjingbao_events";
const VISIT_KEY = "mianjingbao_visit_ts";
const USAGE_KEY = "mianjingbao_usage_count";
const MAX_EVENTS = 500;
const FREE_LIMIT = 3;
const DEDUP_MS = 1000;

let lastTrackedKey = "";
let lastTrackedTs = 0;

function readEvents(): TrackEvent[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeEvents(events: TrackEvent[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(events.slice(-MAX_EVENTS)));
  } catch {}
}

export function track(event: EventName, meta?: Record<string, string | number>): void {
  const dedupKey = `${event}:${JSON.stringify(meta ?? {})}`;
  const now = Date.now();
  if (dedupKey === lastTrackedKey && now - lastTrackedTs < DEDUP_MS) return;
  lastTrackedKey = dedupKey;
  lastTrackedTs = now;

  const entry: TrackEvent = { event, ts: now, meta };
  const events = readEvents();
  events.push(entry);
  writeEvents(events);

  if (process.env.NODE_ENV === "development") {
    console.log(`[track] ${event}`, meta ?? "");
  }
}

export function trackPageView(page: string): void {
  if (typeof window === "undefined") return;

  const lastVisit = localStorage.getItem(VISIT_KEY);
  if (lastVisit) {
    const daysSince = (Date.now() - parseInt(lastVisit, 10)) / (1000 * 60 * 60 * 24);
    if (daysSince >= 1) {
      track("return_visit", { daysSince: Math.round(daysSince * 10) / 10 });
    }
  }
  localStorage.setItem(VISIT_KEY, String(Date.now()));

  track("page_view", { page, duration: 0 });
}

export function trackPageLeave(page: string): void {
  if (typeof window === "undefined") return;
  const lastVisit = localStorage.getItem(VISIT_KEY);
  if (lastVisit) {
    const duration = Math.round((Date.now() - parseInt(lastVisit, 10)) / 1000);
    if (duration > 0) {
      track("page_leave", { page, duration });
    }
  }
}

export function getUsageCount(): number {
  if (typeof window === "undefined") return 0;
  try {
    return parseInt(localStorage.getItem(USAGE_KEY) || "0", 10);
  } catch {
    return 0;
  }
}

export function incrementUsageCount(): number {
  const count = getUsageCount() + 1;
  if (typeof window !== "undefined") {
    localStorage.setItem(USAGE_KEY, String(count));
  }
  return count;
}

const getPaymentRemainingLoops = () => 999;
const isPro = () => false;

export function isFreeLimitReached(): boolean {
  if (typeof window === "undefined") return false;
  if (isPro()) return false;
  return getPaymentRemainingLoops() <= 0;
}

export function getFreeLimit(): number {
  return FREE_LIMIT;
}

export function getRemainingFree(): number {
  if (typeof window === "undefined") return FREE_LIMIT;
  if (isPro()) return 999;
  return getPaymentRemainingLoops();
}

export function getEvents(): TrackEvent[] {
  return readEvents();
}

export function getEventCounts(): Record<string, number> {
  const events = readEvents();
  const counts: Record<string, number> = {};
  for (const e of events) {
    counts[e.event] = (counts[e.event] || 0) + 1;
  }
  return counts;
}

export function getAnalytics() {
  const events = readEvents();
  const now = Date.now();
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const weekEvents = events.filter((e) => e.ts > weekAgo);

  const pageViews = weekEvents.filter((e) => e.event === "page_view").length;
  const submissions = weekEvents.filter((e) => e.event === "submit_analysis").length;
  const results = weekEvents.filter((e) => e.event === "view_result").length;
  const trainingClicks = weekEvents.filter((e) => e.event === "click_training").length;
  const shareClicks = weekEvents.filter((e) => e.event === "click_share").length;
  const returnVisits = weekEvents.filter((e) => e.event === "return_visit").length;
  const upgradeClicks = weekEvents.filter((e) => e.event === "click_upgrade").length;

  const completionRate = submissions > 0 ? Math.round((results / submissions) * 100) : 0;
  const trainingRate = results > 0 ? Math.round((trainingClicks / results) * 100) : 0;
  const shareRate = results > 0 ? Math.round((shareClicks / results) * 100) : 0;

  const leaveEvents = weekEvents.filter((e) => e.event === "page_leave" && e.meta?.duration);
  const avgDuration = leaveEvents.length > 0
    ? Math.round(leaveEvents.reduce((sum, e) => sum + (e.meta?.duration as number || 0), 0) / leaveEvents.length)
    : 0;

  const pageLeaveCounts: Record<string, number> = {};
  for (const e of leaveEvents) {
    const page = String(e.meta?.page || "unknown");
    pageLeaveCounts[page] = (pageLeaveCounts[page] || 0) + 1;
  }
  const topExitPage = Object.entries(pageLeaveCounts).sort(([, a], [, b]) => b - a)[0]?.[0] || "-";

  return {
    weekViews: pageViews,
    submissions,
    results,
    completionRate,
    trainingRate,
    shareRate,
    returnVisits,
    avgDuration,
    topExitPage,
    upgradeClicks,
    freeUsed: getUsageCount(),
    freeLimit: FREE_LIMIT,
  };
}

export function clearEvents(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(USAGE_KEY);
}
