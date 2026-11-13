"use client";

import { WifiOff, RefreshCw, Home } from "lucide-react";
import NextLink from "next/link";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useTranslations } from "next-intl";

export function NetworkFallback() {
  const t = useTranslations("errors");
  return (
    <div className="flex items-center justify-center p-4">
      <GlassCard className="max-w-sm w-full text-center">
        <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-3">
          <WifiOff className="w-5 h-5 text-red-500" />
        </div>
        <p className="text-sm font-medium mb-1">{t("networkErrorTitle")}</p>
        <p className="text-xs text-muted-foreground mb-3">{t("networkErrorDesc")}</p>
        <div className="flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" render={<NextLink href="/" />} nativeButton={false} className="gap-1.5 rounded-xl">
            <Home className="w-3.5 h-3.5" />
            {t("home")}
          </Button>
          <Button size="sm" onClick={() => window.location.reload()} className="gap-1.5 rounded-xl">
            <RefreshCw className="w-3.5 h-3.5" />
            {t("refreshPage")}
          </Button>
        </div>
      </GlassCard>
    </div>
  );
}
