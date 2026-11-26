/**
 * F39 语音能力：只封装浏览器/系统提供的 Web Speech 能力。
 *
 * - 语音合成通常由系统语音完成；语音识别是否联网取决于 WebView/系统实现。
 * - 因此语音输入默认关闭，首次使用必须明确授权；不支持时明确降级。
 */

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface RecognitionHandlers {
  onFinal: (text: string) => void;
  onError: (code: string) => void;
  onEnd: () => void;
}

export interface RecognitionHandle {
  start: () => boolean;
  stop: () => void;
  abort: () => void;
}

type RecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type RecognitionConstructor = new () => RecognitionLike;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const candidate = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition ?? null;
}

export function recognitionSupported(): boolean {
  return recognitionConstructor() !== null;
}

export function synthesisSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function createRecognition(
  locale: string,
  handlers: RecognitionHandlers,
): RecognitionHandle | null {
  const Constructor = recognitionConstructor();
  if (!Constructor) return null;
  const recognition = new Constructor();
  recognition.lang = locale === "en" ? "en-US" : "zh-CN";
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.onresult = (event) => {
    let text = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (result?.isFinal) text += result[0]?.transcript ?? "";
    }
    if (text.trim()) handlers.onFinal(text.trim());
  };
  recognition.onerror = (event) => handlers.onError(event.error ?? "unknown");
  recognition.onend = () => handlers.onEnd();
  return {
    start: () => {
      try {
        recognition.start();
        return true;
      } catch {
        handlers.onError("start_failed");
        return false;
      }
    },
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // Already stopped.
      }
    },
    abort: () => {
      recognition.onerror = null;
      recognition.onresult = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // The recognizer may already have ended.
      }
    },
  };
}

export function speak(text: string, locale: string, onEnd?: () => void, onError?: () => void): boolean {
  if (!synthesisSupported() || !text.trim()) return false;
  const language = locale === "en" ? "en-US" : "zh-CN";
  const localVoices = window.speechSynthesis.getVoices().filter((voice) => voice.localService);
  const voice = localVoices.find((voice) => voice.lang === language) ??
    localVoices.find((voice) => voice.lang.split("-")[0] === language.split("-")[0]);
  if (!voice) return false;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = voice.lang;
  utterance.voice = voice;
  utterance.rate = 1;
  utterance.onend = () => {
    onEnd?.();
  };
  utterance.onerror = (event) => {
    if (event.error !== "canceled" && event.error !== "interrupted") onError?.();
    onEnd?.();
  };
  try {
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  if (!synthesisSupported()) return;
  window.speechSynthesis.cancel();
}
