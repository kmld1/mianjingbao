"use client";

import { useEffect } from "react";
import NextLink from "next/link";
import { Home, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4 sm:px-6">
      <GlassCard className="max-w-sm w-full text-center">
        <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
          <svg className="w-6 h-6 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <h2 className="text-base font-semibold text-foreground mb-1">页面加载出错</h2>
        <p className="text-xs text-muted-foreground mb-4 max-w-xs mx-auto">{error.message || "发生了未知错误"}</p>
        <div className="flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" render={<NextLink href="/" />} nativeButton={false} className="gap-1.5 rounded-xl">
            <Home className="w-3.5 h-3.5" />
            首页
          </Button>
          <Button size="sm" onClick={reset} className="gap-1.5 rounded-xl">
            <RefreshCw className="w-3.5 h-3.5" />
            重试
          </Button>
        </div>
      </GlassCard>
    </div>
  );
}
