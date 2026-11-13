"use client";

import { AvatarStateType, AvatarMoodType, AVATAR_STYLE_CONFIGS, AVATAR_STATE_LABELS, AVATAR_MOOD_LABELS, AVATAR_STATE_COLORS, AVATAR_MOOD_COLORS } from "@/lib/avatar";
import type { CompanyStyleType } from "@/lib/types";
import { User, MessageCircle, AlertTriangle, ThumbsUp, Gauge, ClipboardCheck, Ear, Clock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

interface InterviewAvatarProps {
  styleType: CompanyStyleType;
  state: AvatarStateType;
  mood: AvatarMoodType;
  pressureLevel: number;
  companyName?: string;
  isSpeaking?: boolean;
  isListening?: boolean;
  compact?: boolean;
}

const STATE_ICONS: Record<AvatarStateType, React.ElementType> = {
  welcome: User,
  questioning: MessageCircle,
  challenging: AlertTriangle,
  approving: ThumbsUp,
  pressuring: Gauge,
  summarizing: ClipboardCheck,
  listening: Ear,
  thinking: Clock,
};

export function InterviewAvatar({
  styleType,
  state,
  mood,
  pressureLevel,
  companyName,
  isSpeaking,
  isListening,
  compact = false,
}: InterviewAvatarProps) {
  const t = useTranslations("mockInterview");
  const appLocale = useLocale();
  const config = AVATAR_STYLE_CONFIGS[styleType];
  const stateColor = AVATAR_STATE_COLORS[state];
  const moodColor = AVATAR_MOOD_COLORS[mood];
  const StateIcon = STATE_ICONS[state];
  const locale = appLocale.startsWith("zh") ? "zh" : "en";
  const interviewerName = locale === "en" ? config.nameEn || config.name : config.name;
  const interviewerTitle = locale === "en" ? config.titleEn || config.title : config.title;
  const stateLabel = AVATAR_STATE_LABELS[state][locale];
  const moodLabel = AVATAR_MOOD_LABELS[mood][locale];

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1">
        <div
          className="relative w-10 h-10 rounded-full flex items-center justify-center"
          style={{
            backgroundColor: `${config.colorPrimary}15`,
            border: `2px solid ${stateColor}`,
            animation: isSpeaking ? "avatar-pulse 1.5s ease-in-out infinite" : isListening ? "avatar-breathe 3s ease-in-out infinite" : undefined,
          }}
        >
          <span className="text-base">{config.iconEmoji}</span>
        </div>
        <div className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: stateColor }} />
          <span className="text-[10px] text-muted-foreground">{stateLabel}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-4">
      <div className="flex flex-col items-center gap-2">
        <div
          className="relative w-16 h-16 rounded-full flex items-center justify-center"
          style={{
            backgroundColor: `${config.colorPrimary}15`,
            border: `3px solid ${stateColor}`,
            animation: isSpeaking ? "avatar-pulse 1.5s ease-in-out infinite" : isListening ? "avatar-breathe 3s ease-in-out infinite" : undefined,
          }}
        >
          <span className="text-2xl">{config.iconEmoji}</span>
          <div
            className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full flex items-center justify-center border-2 border-background"
            style={{ backgroundColor: stateColor }}
          >
            <StateIcon className="w-2.5 h-2.5 text-white" />
          </div>
        </div>
      </div>

      <div className="flex-1 min-w-0 space-y-1.5">
        <div>
          <p className="text-sm font-medium truncate">{interviewerName}</p>
          <p className="text-[11px] text-muted-foreground truncate">{interviewerTitle}</p>
          {companyName && (
            <p className="text-[10px] text-muted-foreground/70 truncate">{companyName}</p>
          )}
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: stateColor }} />
            <span className="text-xs text-muted-foreground">{stateLabel}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: moodColor }} />
            <span className="text-xs text-muted-foreground">{moodLabel}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-foreground w-8">{t("avatarPressure")}</span>
          <div className="flex-1 h-1.5 rounded-full bg-muted/30 overflow-hidden max-w-[120px]">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${Math.min(100, pressureLevel * 10)}%`,
                backgroundColor: pressureLevel >= 8 ? "#ef4444" : pressureLevel >= 5 ? "#f59e0b" : "#10b981",
              }}
            />
          </div>
          <span className="text-[10px] font-medium text-muted-foreground">{pressureLevel}/10</span>
        </div>
      </div>

      <style jsx>{`
        @keyframes avatar-pulse {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.05); }
        }
        @keyframes avatar-breathe {
          0%, 100% { transform: scale(1); opacity: 1; }
          50% { transform: scale(1.03); opacity: 0.9; }
        }
      `}</style>
    </div>
  );
}
