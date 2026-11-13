"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { getTranscribeProvider } from "@/lib/voice/providers";

type VoiceInputStatus = "idle" | "recording" | "transcribing" | "error";

interface UseVoiceInputOptions {
  lang?: string;
  onResult?: (text: string) => void;
  onError?: (error: string) => void;
}

interface UseVoiceInputReturn {
  status: VoiceInputStatus;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  isSupported: boolean;
  interimText: string;
  duration: number;
}

export function useVoiceInput(options: UseVoiceInputOptions = {}): UseVoiceInputReturn {
  const { lang = "zh-CN", onResult, onError } = options;
  const [status, setStatus] = useState<VoiceInputStatus>("idle");
  const [interimText, setInterimText] = useState("");
  const [duration, setDuration] = useState(0);
  const statusRef = useRef<VoiceInputStatus>("idle");
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef<number>(0);

  const provider = getTranscribeProvider();
  const isSupported = typeof window !== "undefined" && provider.isSupported();

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    clearTimer();
    startTimeRef.current = Date.now();
    setDuration(0);
    timerRef.current = setInterval(() => {
      setDuration(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 200);
  }, [clearTimer]);

  const stop = useCallback(() => {
    provider.stop();
    clearTimer();
    statusRef.current = "idle";
    setStatus("idle");
    setInterimText("");
  }, [provider, clearTimer]);

  const cancel = useCallback(() => {
    provider.abort();
    clearTimer();
    statusRef.current = "idle";
    setStatus("idle");
    setInterimText("");
    setDuration(0);
  }, [provider, clearTimer]);

  const start = useCallback(() => {
    if (!isSupported) {
      onError?.("speech_not_supported");
      return;
    }
    if (statusRef.current === "recording") {
      stop();
      return;
    }

    cancel();

    provider.start(
      lang,
      (text, isFinal) => {
        if (isFinal) {
          onResult?.(text);
          setInterimText("");
        } else {
          setInterimText(text);
        }
      },
      (error) => {
        clearTimer();
        statusRef.current = "error";
        setStatus("error");
        onError?.(error);
        setTimeout(() => {
          statusRef.current = "idle";
          setStatus("idle");
        }, 2000);
      },
      (state) => {
        if (state === "recording") {
          statusRef.current = "recording";
          setStatus("recording");
          startTimer();
        } else if (state === "transcribing") {
          statusRef.current = "transcribing";
          setStatus("transcribing");
          clearTimer();
        } else {
          statusRef.current = "idle";
          setStatus("idle");
          clearTimer();
        }
      }
    );
  }, [isSupported, lang, onResult, onError, stop, cancel, provider, startTimer, clearTimer]);

  useEffect(() => {
    return () => {
      provider.abort();
      clearTimer();
    };
  }, [provider, clearTimer]);

  return { status, start, stop, cancel, isSupported, interimText, duration };
}
