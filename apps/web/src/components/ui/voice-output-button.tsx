"use client";

import { Button } from "@/components/ui/button";
import { Volume2, VolumeX, Pause, Play } from "lucide-react";
import { useVoiceOutput } from "@/hooks/use-voice-output";
import { useTranslations } from "next-intl";

interface VoiceOutputButtonProps {
  text: string;
  lang?: string;
  className?: string;
  size?: "sm" | "default" | "lg" | "icon";
  variant?: "outline" | "default" | "ghost" | "secondary" | "destructive" | "link";
}

export function VoiceOutputButton({
  text,
  lang,
  className,
  size = "icon",
  variant = "ghost",
}: VoiceOutputButtonProps) {
  const t = useTranslations("voice");
  const { status, speak, pause, resume, stop, isSupported } = useVoiceOutput({ lang });

  if (!isSupported) return null;

  const handleClick = () => {
    if (status === "idle") {
      speak(text);
    } else if (status === "playing") {
      pause();
    } else if (status === "paused") {
      resume();
    }
  };

  const handleStop = (e: React.MouseEvent) => {
    e.stopPropagation();
    stop();
  };

  return (
    <div className="flex items-center gap-0.5">
      <Button
        variant={variant}
        size={size}
        className={`gap-1 ${status !== "idle" ? "text-primary" : ""} ${className || ""}`}
        onClick={handleClick}
        title={status === "idle" ? t("readAloud") : status === "playing" ? t("pause") : t("resume")}
      >
        {status === "idle" ? (
          <Volume2 className="w-4 h-4" />
        ) : status === "playing" ? (
          <Pause className="w-4 h-4" />
        ) : (
          <Play className="w-4 h-4" />
        )}
        {size !== "icon" && (
          <span className="text-xs">
            {status === "idle" ? t("readAloud") : status === "playing" ? t("pause") : t("resume")}
          </span>
        )}
      </Button>
      {status !== "idle" && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground hover:text-red-400"
          onClick={handleStop}
          title={t("stop")}
        >
          <VolumeX className="w-3.5 h-3.5" />
        </Button>
      )}
    </div>
  );
}
