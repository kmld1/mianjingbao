"use client";

import { Button } from "@/components/ui/button";
import { Mic, MicOff, Loader2, X } from "lucide-react";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useSyncExternalStore } from "react";

interface VoiceInputButtonProps {
  onResult: (text: string) => void;
  lang?: string;
  className?: string;
  size?: "sm" | "default" | "lg" | "icon";
  variant?: "outline" | "default" | "ghost" | "secondary" | "destructive" | "link";
}

function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function VoiceInputButton({
  onResult,
  lang,
  className,
  size = "sm",
  variant = "outline",
}: VoiceInputButtonProps) {
  const t = useTranslations("voice");
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);

  const handleResult = (text: string) => {
    onResult(text);
    toast.success(t("transcribeSuccess"));
  };

  const handleError = (error: string) => {
    if (error === "speech_not_supported") {
      toast.error(t("notSupported"));
    } else if (error === "not-allowed") {
      toast.error(t("micDenied"));
    } else {
      toast.error(t("transcribeError"));
    }
  };

  const { status, start, stop, cancel, isSupported, interimText, duration } = useVoiceInput({
    lang,
    onResult: handleResult,
    onError: handleError,
  });

  if (!mounted || !isSupported) return null;

  if (status === "recording") {
    return (
      <div className="relative">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-red-500/10 border border-red-500/20">
            <div className="flex items-center gap-0.5">
              <span className="w-1 h-3 rounded-full bg-red-500 animate-pulse" />
              <span className="w-1 h-4 rounded-full bg-red-500 animate-pulse" style={{ animationDelay: "100ms" }} />
              <span className="w-1 h-2 rounded-full bg-red-500 animate-pulse" style={{ animationDelay: "200ms" }} />
              <span className="w-1 h-5 rounded-full bg-red-500 animate-pulse" style={{ animationDelay: "300ms" }} />
              <span className="w-1 h-3 rounded-full bg-red-500 animate-pulse" style={{ animationDelay: "400ms" }} />
            </div>
            <span className="text-xs font-mono text-red-500">{formatDuration(duration)}</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-red-400 hover:text-red-500 hover:bg-red-500/10"
            onClick={stop}
            title={t("stopRecording")}
          >
            <MicOff className="w-3.5 h-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-red-400"
            onClick={cancel}
            title={t("cancel")}
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
        {interimText && (
          <div className="absolute bottom-full left-0 mb-2 max-w-[280px] p-2.5 rounded-lg bg-foreground text-background text-xs z-10 whitespace-pre-wrap leading-relaxed">
            {interimText}
          </div>
        )}
      </div>
    );
  }

  if (status === "transcribing") {
    return (
      <Button variant="outline" size={size} className={`gap-1.5 ${className || ""}`} disabled>
        <Loader2 className="w-4 h-4 animate-spin" />
        {t("transcribing")}
      </Button>
    );
  }

  if (status === "error") {
    return (
      <Button variant="outline" size={size} className={`gap-1.5 text-red-400 border-red-400/30 ${className || ""}`} onClick={start}>
        <Mic className="w-4 h-4" />
        {t("retry")}
      </Button>
    );
  }

  return (
    <Button
      variant={variant}
      size={size}
      className={`gap-1.5 ${className || ""}`}
      onClick={start}
    >
      <Mic className="w-4 h-4" />
      {t("voiceInput")}
    </Button>
  );
}
