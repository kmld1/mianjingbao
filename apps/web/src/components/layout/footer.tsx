"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";

export function Footer() {
  const t = useTranslations();
  return (
    <footer className="border-t border-border px-4 py-4">
      <div className="max-w-4xl mx-auto">
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          <Link href="/privacy" className="text-xs text-muted-foreground hover:text-foreground">{t("footer.privacy")}</Link>
          <Link href="/terms" className="text-xs text-muted-foreground hover:text-foreground">{t("footer.terms")}</Link>
          <Link href="/about" className="text-xs text-muted-foreground hover:text-foreground">{t("footer.about")}</Link>
        </div>
      </div>
    </footer>
  );
}
