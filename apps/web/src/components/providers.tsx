"use client";

import { NetworkProvider } from "@/hooks/use-network";
import { Suspense, useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { ensureLegacyPersonalDraftsMigrated, flushDesktopDrafts, invalidateDesktopDraftEntries, registerDesktopDraftFlusher } from "@/lib/desktop-drafts-client";
import { ensureLegacyAnalysisDrillsMigrated, flushAnalysisDrills } from "@/lib/analysis-drills-client";
import { DesktopTitlebar } from "@/components/layout/desktop-titlebar";

function DraftNavigationFlusher() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const navigationKey = `${pathname}?${searchParams.toString()}`;

  useEffect(() => {
    void flushDesktopDrafts().catch(() => {});
    return invalidateDesktopDraftEntries;
  }, [navigationKey]);

  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  // One-time cleanup of personal text cached by older desktop builds.
  useEffect(() => {
    if (!getDesktopBridge()) return;
    const unregister = registerDesktopDraftFlusher(flushAnalysisDrills);
    void ensureLegacyPersonalDraftsMigrated().catch(() => {});
    void ensureLegacyAnalysisDrillsMigrated().catch(() => {});
    return unregister;
  }, []);

  useEffect(() => {
    const bridge = getDesktopBridge();
    let previousInert: boolean | undefined;
    const release = () => {
      if (previousInert === undefined) return;
      document.body.inert = previousInert;
      previousInert = undefined;
    };
    const unsubscribe = bridge?.onBeforeClose(async (purpose) => {
      if (previousInert === undefined) previousInert = document.body.inert;
      document.body.inert = true;
      invalidateDesktopDraftEntries();
      await flushDesktopDrafts();
      if (purpose === "maintenance") await ensureLegacyPersonalDraftsMigrated();
    }, release);
    return () => {
      unsubscribe?.();
      release();
    };
  }, []);

  // 隐藏页签或离开页面时强制排空共享草稿队列，不在单页加防抖。
  useEffect(() => {
    const drain = () => { void flushDesktopDrafts().catch(() => {}); };
    const onPageHide = () => { invalidateDesktopDraftEntries(); drain(); };
    const onVisibility = () => { if (document.visibilityState === "hidden") drain(); };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <NetworkProvider>
      <Suspense fallback={null}><DraftNavigationFlusher /></Suspense>
      <DesktopTitlebar />
      {children}
    </NetworkProvider>
  );
}
