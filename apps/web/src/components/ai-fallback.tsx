"use client";

import { AlertTriangle, RefreshCw, Home } from "lucide-react";
import NextLink from "next/link";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useTranslations } from "next-intl";

interface AIFallbackProps {
  error?: string;
  onRetry?: () => void;
}

export function AIFallback({ error, onRetry }: AIFallbackProps) {
  const t = useTranslations("errors");
  const message = error === "rate_limited"
    ? t("rateLimited")
    : error === "api_key_missing" || error === "apiKeyMissing"
      ? t("apiKeyMissing")
      : error === "timeout"
        ? t("mockInterviewTimeout")
        : t("serviceError");

  return (
    <div className="flex items-center justify-center p-4">
      <GlassCard className="max-w-sm w-full text-center">
        <div className="w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center mx-auto mb-3">
          <AlertTriangle className="w-5 h-5 text-amber-500" />
        </div>
        <p className="text-sm font-medium mb-1">{t("aiServiceError")}</p>
        <p className="text-xs text-muted-foreground mb-3">
          {message}
        </p>
        <div className="flex items-center justify-center gap-2">
          <Button variant="outline" size="sm" render={<NextLink href="/" />} nativeButton={false} className="gap-1.5 rounded-xl">
            <Home className="w-3.5 h-3.5" />
            {t("home")}
          </Button>
          {onRetry && (
            <Button size="sm" onClick={onRetry} className="gap-1.5 rounded-xl">
              <RefreshCw className="w-3.5 h-3.5" />
              {t("retryAnalyze")}
            </Button>
          )}
        </div>
      </GlassCard>
    </div>
  );
}
