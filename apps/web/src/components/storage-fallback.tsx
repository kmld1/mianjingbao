"use client";

import { HardDrive, Home } from "lucide-react";
import NextLink from "next/link";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useTranslations } from "next-intl";

export function StorageFallback() {
  const t = useTranslations("errors");
  return (
    <div className="flex items-center justify-center p-4">
      <GlassCard className="max-w-sm w-full text-center">
        <div className="w-10 h-10 rounded-full bg-muted/10 flex items-center justify-center mx-auto mb-3">
          <HardDrive className="w-5 h-5 text-muted-foreground" />
        </div>
        <p className="text-sm font-medium mb-1">{t("storageUnavailable")}</p>
        <p className="text-xs text-muted-foreground mb-3">{t("storageUnavailableDesc")}</p>
        <Button variant="outline" size="sm" render={<NextLink href="/" />} nativeButton={false} className="gap-1.5 rounded-xl">
          <Home className="w-3.5 h-3.5" />
          {t("backToHome")}
        </Button>
      </GlassCard>
    </div>
  );
}
