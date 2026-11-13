"use client";

import { useTranslations } from "next-intl";

interface SuggestionsProps {
  suggestions: string[];
}

export function Suggestions({ suggestions }: SuggestionsProps) {
  const t = useTranslations("analysis");

  return (
    <section className="workspace-section">
      <h3 className="mb-3 text-sm font-semibold">{t("suggestions")}</h3>
      <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
        {suggestions.map((suggestion, index) => <li key={index} className="break-words">{suggestion}</li>)}
      </ol>
    </section>
  );
}
