"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

export function AIErrorHint({
  code,
  providerBaseURL,
  onRetry,
}: {
  code: string;
  providerBaseURL?: string;
  onRetry?: () => void;
}) {
  const t = useTranslations();
  const [showDetails, setShowDetails] = useState(false);

  const message = t(`aiError.${code}`);
  const isLocalUnreachable = code === "AI_PROVIDER_UNREACHABLE" && providerBaseURL;

  return (
    <div className="mt-4 rounded-xl border border-border bg-card p-4 text-left">
      {isLocalUnreachable ? (
        <>
          <p className="text-sm font-semibold">{t("aiError.localUnreachableTitle")}</p>
          <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">
            {t("aiError.localUnreachableBody", { baseURL: providerBaseURL })}
          </p>
        </>
      ) : (
        <p className="text-sm">{message || code}</p>
      )}
      <div className="mt-3 flex items-center gap-2">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-transform active:scale-95"
          >
            {t("aiError.retry")}
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowDetails((value) => !value)}
          className="inline-flex rounded-full px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted"
        >
          {t("aiError.details")}
        </button>
      </div>
      {showDetails && (
        <p className="mt-2 break-all font-mono text-xs text-muted-foreground">
          {code}
          {providerBaseURL ? ` · ${providerBaseURL}` : ""}
        </p>
      )}
    </div>
  );
}
