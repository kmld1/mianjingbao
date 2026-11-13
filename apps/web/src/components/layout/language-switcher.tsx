"use client";

import { useLocale, useTranslations } from "next-intl";
import { getPathname, usePathname } from "@/i18n/navigation";
import { Globe } from "lucide-react";

const LANGUAGES = [
  { code: "zh-CN" as const, label: "中", name: "简体中文" },
  { code: "en" as const, label: "EN", name: "English" },
];

export function LanguageSwitcher() {
  const locale = useLocale();
  const pathname = usePathname();
  const t = useTranslations("settings");

  const currentIndex = LANGUAGES.findIndex((l) => l.code === locale);
  const nextLang = LANGUAGES[(currentIndex + 1) % LANGUAGES.length];

  const toggleLocale = () => {
    document.cookie = `NEXT_LOCALE=${nextLang.code};path=/;max-age=${60 * 60 * 24 * 365};SameSite=Lax`;
    const targetPath = getPathname({ locale: nextLang.code, href: pathname || "/" });
    // A document navigation also refreshes the root layout's HTML language.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`${targetPath}${window.location.search}${window.location.hash}`);
  };

  return (
    <button
      type="button"
      onClick={toggleLocale}
      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring transition-colors"
      aria-label={t("switchLanguage", { language: nextLang.name })}
    >
      <Globe className="w-3.5 h-3.5" />
      <span>{nextLang.label}</span>
    </button>
  );
}
