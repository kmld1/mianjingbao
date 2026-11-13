"use client";

import { AvatarStateType, AvatarMoodType, AVATAR_STYLE_CONFIGS, AVATAR_STATE_LABELS, AVATAR_MOOD_LABELS } from "@/lib/avatar";
import { useLocale, useTranslations } from "next-intl";
import type { CompanyStyleType } from "@/lib/types";

interface AvatarStatusBarProps {
  styleType: CompanyStyleType;
  state: AvatarStateType;
  mood: AvatarMoodType;
  pressureLevel: number;
  companyName?: string;
  isSpeaking?: boolean;
}

export function AvatarStatusBar({
  styleType,
  state,
  mood,
  pressureLevel,
  companyName,
  isSpeaking,
}: AvatarStatusBarProps) {
  const config = AVATAR_STYLE_CONFIGS[styleType];
  const t = useTranslations("mockInterview");
  const language = useLocale().startsWith("en") ? "en" : "zh";
  const stateLabel = AVATAR_STATE_LABELS[state][language];
  const moodLabel = AVATAR_MOOD_LABELS[mood][language];

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-medium">{language === "en" ? config.nameEn : config.name}</span>
        {companyName && (
          <span className="text-[10px] text-muted-foreground truncate max-w-[80px]">{companyName}</span>
        )}
      </div>

      <span className="text-muted-foreground">{stateLabel}</span>
      <span className="text-muted-foreground">{moodLabel}</span>
      <span className="text-muted-foreground">{t("statusPressure")} {pressureLevel}/10</span>

      {isSpeaking && (
        <span className="text-muted-foreground">{t("statusReadingAloud")}</span>
      )}
    </div>
  );
}
