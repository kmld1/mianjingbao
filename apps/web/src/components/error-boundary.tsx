"use client";

import { Component } from "react";
import NextLink from "next/link";
import type { ReactNode, ErrorInfo } from "react";
import { GlassCard } from "@/components/ui/glass-card";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";

function ErrorFallback({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("errors");
  return (
    <div className="flex items-center justify-center min-h-[300px] p-4 sm:p-8">
      <GlassCard className="max-w-sm w-full text-center">
        <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-4">
          <svg className="w-6 h-6 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
        </div>
        <p className="text-sm font-medium mb-1">{t("pageError")}</p>
        <p className="text-xs text-muted-foreground mb-4">{t("refreshRetry")}</p>
        <div className="flex items-center justify-center gap-2">
          <Button
            variant="outline"
            size="sm"
            render={<NextLink href="/" />}
            nativeButton={false}
            className="rounded-xl"
          >
            {t("backToHome")}
          </Button>
          <Button
            size="sm"
            onClick={onRetry}
            className="rounded-xl"
          >
            {t("retry")}
          </Button>
        </div>
      </GlassCard>
    </div>
  );
}

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[ErrorBoundary]", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return <ErrorFallback onRetry={() => this.setState({ hasError: false, error: undefined })} />;
    }
    return this.props.children;
  }
}
