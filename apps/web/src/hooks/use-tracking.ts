"use client";

import { track, trackPageView, trackPageLeave } from "@/lib/tracker";
import { api } from "@/lib/api-client";

export function useTracking() {
  const trackEvent = (event: string, meta?: Record<string, string | number>) => {
    track(event as Parameters<typeof track>[0], meta);
    api.tracking.eventLog(event, meta).catch(() => {});
  };

  const trackPage = (page: string) => {
    trackPageView(page);
    api.tracking.eventLog("page_view", { page }).catch(() => {});
  };

  const trackLeave = (page: string) => {
    trackPageLeave(page);
  };

  return { trackEvent, trackPage, trackLeave };
}
