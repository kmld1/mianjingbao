"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { getSpeakProvider } from "@/lib/voice/providers";

type VoiceOutputStatus = "idle" | "playing" | "paused";

interface UseVoiceOutputOptions {
  lang?: string;
  rate?: number;
  pitch?: number;
}

interface UseVoiceOutputReturn {
  status: VoiceOutputStatus;
  speak: (text: string) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  isSupported: boolean;
}

export function useVoiceOutput(options: UseVoiceOutputOptions = {}): UseVoiceOutputReturn {
  const { lang = "zh-CN", rate = 1.0, pitch = 1.0 } = options;
  const [status, setStatus] = useState<VoiceOutputStatus>("idle");
  const statusRef = useRef<VoiceOutputStatus>("idle");
  const provider = getSpeakProvider();
  const isSupported = typeof window !== "undefined" && provider.isSupported();

  const stop = useCallback(() => {
    provider.stop();
    statusRef.current = "idle";
    setStatus("idle");
  }, [provider]);

  const speak = useCallback((text: string) => {
    if (!isSupported) return;
    provider.stop();
    statusRef.current = "playing";
    setStatus("playing");
    provider.speak(text, lang, rate, pitch, () => {
      statusRef.current = "idle";
      setStatus("idle");
    });
  }, [isSupported, provider, lang, rate, pitch]);

  const pause = useCallback(() => {
    if (statusRef.current === "playing") {
      provider.pause();
      statusRef.current = "paused";
      setStatus("paused");
    }
  }, [provider]);

  const resume = useCallback(() => {
    if (statusRef.current === "paused") {
      provider.resume();
      statusRef.current = "playing";
      setStatus("playing");
    }
  }, [provider]);

  useEffect(() => {
    return () => {
      provider.stop();
    };
  }, [provider]);

  return { status, speak, pause, resume, stop, isSupported };
}
