export interface VoiceTranscribeProvider {
  name: string;
  isSupported: () => boolean;
  start: (lang: string, onResult: (text: string, isFinal: boolean) => void, onError: (error: string) => void, onStateChange: (state: "recording" | "transcribing" | "idle") => void) => void;
  stop: () => void;
  abort: () => void;
}

export interface VoiceSpeakProvider {
  name: string;
  isSupported: () => boolean;
  speak: (text: string, lang: string, rate: number, pitch: number, onEnd: () => void) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

import type { SpeechProviderConfig } from "../types";

class WebSpeechTranscribeProvider implements VoiceTranscribeProvider {
  name = "web-speech-recognition";
  private recognition: SpeechRecognitionInstance | null = null;

  isSupported() {
    return typeof window !== "undefined" && (
      "SpeechRecognition" in window || "webkitSpeechRecognition" in window
    );
  }

  start(lang: string, onResult: (text: string, isFinal: boolean) => void, onError: (error: string) => void, onStateChange: (state: "recording" | "transcribing" | "idle") => void) {
    this.abort();
    const SR = (window as unknown as Record<string, unknown>).SpeechRecognition
      || (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    const recognition = new (SR as new () => SpeechRecognitionInstance)();
    recognition.lang = lang;
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => onStateChange("recording");
    recognition.onresult = (event: Event) => {
      const srEvent = event as unknown as { resultIndex: number; results: { isFinal: boolean; [0]: { transcript: string } }[] };
      for (let i = srEvent.resultIndex; i < srEvent.results.length; i++) {
        onResult(srEvent.results[i][0].transcript, srEvent.results[i].isFinal);
      }
    };
    recognition.onerror = (event: Event) => {
      const errEvent = event as unknown as { error: string };
      if (errEvent.error === "no-speech" || errEvent.error === "aborted") {
        onStateChange("idle");
        return;
      }
      onError(errEvent.error);
    };
    recognition.onend = () => {
      onStateChange("idle");
      this.recognition = null;
    };

    this.recognition = recognition;
    recognition.start();
  }

  stop() {
    if (this.recognition) {
      this.recognition.stop();
      this.recognition = null;
    }
  }

  abort() {
    if (this.recognition) {
      this.recognition.abort();
      this.recognition = null;
    }
  }
}

class WebSpeechSpeakProvider implements VoiceSpeakProvider {
  name = "web-speech-synthesis";

  isSupported() {
    return typeof window !== "undefined" && "speechSynthesis" in window;
  }

  speak(text: string, lang: string, rate: number, pitch: number, onEnd: () => void) {
    window.speechSynthesis.cancel();
    const cleanText = text.replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F000}-\u{1FAFF}]/gu, "").trim();
    if (!cleanText) { onEnd(); return; }
    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = lang;
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.onend = onEnd;
    utterance.onerror = onEnd;
    window.speechSynthesis.speak(utterance);
  }

  pause() { window.speechSynthesis.pause(); }
  resume() { window.speechSynthesis.resume(); }
  stop() { window.speechSynthesis.cancel(); }
}

type SpeechRecognitionInstance = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: ((this: unknown, ev: Event) => void) | null;
  onresult: ((this: unknown, ev: Event) => void) | null;
  onerror: ((this: unknown, ev: Event) => void) | null;
  onend: ((this: unknown, ev: Event) => void) | null;
};

let _transcribeProvider: VoiceTranscribeProvider | null = null;
let _speakProvider: VoiceSpeakProvider | null = null;

export function getTranscribeProvider(): VoiceTranscribeProvider {
  if (!_transcribeProvider) {
    _transcribeProvider = new WebSpeechTranscribeProvider();
  }
  return _transcribeProvider;
}

export function getSpeakProvider(): VoiceSpeakProvider {
  if (!_speakProvider) {
    _speakProvider = new WebSpeechSpeakProvider();
  }
  return _speakProvider;
}

export function setTranscribeProvider(provider: VoiceTranscribeProvider) {
  _transcribeProvider = provider;
}

export function setSpeakProvider(provider: VoiceSpeakProvider) {
  _speakProvider = provider;
}

export interface SpeechProviderRegistry {
  transcribeProviders: SpeechProviderConfig[];
  speakProviders: SpeechProviderConfig[];
  activeTranscribe: string;
  activeSpeak: string;
}

export function getSpeechProviderRegistry(): SpeechProviderRegistry {
  const transcribeProviders: SpeechProviderConfig[] = [
    { id: "web-speech-recognition", name: "浏览器语音识别", nameEn: "Web Speech Recognition", type: "transcribe", isAvailable: new WebSpeechTranscribeProvider().isSupported(), isDefault: true },
  ];
  const speakProviders: SpeechProviderConfig[] = [
    { id: "web-speech-synthesis", name: "浏览器语音合成", nameEn: "Web Speech Synthesis", type: "speak", isAvailable: new WebSpeechSpeakProvider().isSupported(), isDefault: true },
  ];
  return {
    transcribeProviders,
    speakProviders,
    activeTranscribe: "web-speech-recognition",
    activeSpeak: "web-speech-synthesis",
  };
}
