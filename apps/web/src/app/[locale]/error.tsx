"use client";

import { useEffect } from "react";
import NextLink from "next/link";
import { useTranslations } from "next-intl";
import { Home, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";

export default function LocaleError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("errors");

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="workspace-page">
      <WorkspaceHeading title={t("componentError")} description={error.message || t("serviceError")} />
      <div className="workspace-section flex flex-wrap gap-2">
          <Button variant="outline" size="sm" render={<NextLink href="/" />} nativeButton={false} className="gap-1.5">
            <Home className="w-3.5 h-3.5" />
            {t("home")}
          </Button>
          <Button size="sm" onClick={reset} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" />
            {t("retry")}
          </Button>
      </div>
    </main>
  );
}
