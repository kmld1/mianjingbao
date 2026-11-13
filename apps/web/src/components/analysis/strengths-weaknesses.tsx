"use client";

import { useTranslations } from "next-intl";

interface StrengthsWeaknessesProps {
  strengths: string[];
  weaknesses: string[];
}

export function StrengthsWeaknesses({ strengths, weaknesses }: StrengthsWeaknessesProps) {
  const t = useTranslations("analysis");

  return (
    <section className="workspace-section grid gap-6 md:grid-cols-2">
      {[
        { title: t("strengths"), items: strengths },
        { title: t("weaknesses"), items: weaknesses },
      ].map(({ title, items }) => (
        <div key={title} className="min-w-0">
          <h3 className="mb-2 text-sm font-semibold">{title}</h3>
          <ul className="list-disc space-y-1.5 pl-4 text-sm leading-relaxed text-muted-foreground">
            {items.map((item, index) => <li key={index} className="break-words">{item}</li>)}
          </ul>
        </div>
      ))}
    </section>
  );
}
