/** F39. The macOS path uses installed models. Web Speech requires separate consent. */
import {dictation,isTauri} from "@/services/ipc";

export const nativeSpeech = () => isTauri() && navigator.userAgent.includes("Macintosh");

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
  onStarted?: () => void;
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
  return nativeSpeech() || recognitionConstructor() !== null;
}

export function synthesisSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

function localRecognition(locale:string,handlers:RecognitionHandlers): RecognitionHandle {
  const token=crypto.getRandomValues(new Uint32Array(1))[0];
  let request:Promise<void>|undefined;
  let ended=false;
  const end=(code?:string)=>{
    if(ended) return;
    ended=true;
    if(code) handlers.onError(code);
    else handlers.onEnd();
  };
  const stop=(discard:boolean)=>{
    if(ended) return;
    if(discard) ended=true;
    // Wait for native registration so a quick cancel cannot be overtaken by start.
    void request?.then(()=>dictation.end(token,discard)).catch(()=>end("start_failed"));
  };
  return {
    start:()=>{
      request=dictation.start(token,locale,({status,text})=>{
        if(ended) return;
        if(status===1){handlers.onStarted?.();return;}
        if(status===0 && text) handlers.onFinal(text);
        end(({2:"not-allowed",3:"audio-capture",4:"unavailable",5:"aborted",6:"no-speech"} as Record<number,string>)[status]);
      });
      void request.catch(()=>end("start_failed"));
      return true;
    },
    stop:()=>stop(false),abort:()=>stop(true),
  };
}

export function createRecognition(
  locale: string,
  handlers: RecognitionHandlers,
): RecognitionHandle | null {
  if(nativeSpeech()) return localRecognition(locale,handlers);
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
        handlers.onStarted?.();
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

let speechGeneration=0;
export async function speak(text: string, locale: string, onEnd?: () => void, onError?: () => void): Promise<boolean> {
  if (!synthesisSupported() || !text.trim()) return false;
  const language = locale === "en" ? "en-US" : "zh-CN";
  stopSpeaking();
  const generation=speechGeneration;
  const local=()=>window.speechSynthesis.getVoices().filter((voice)=>voice.localService);
  let localVoices=local();
  // WKWebView initially reports zero voices, sometimes without voiceschanged.
  for(let i=0;!localVoices.length && i<30;i++){
    await new Promise<void>((resolve)=>window.setTimeout(resolve,80));
    if(generation!==speechGeneration) return false;
    localVoices=local();
  }
  const voice = localVoices.find((voice) => voice.lang === language) ??
    localVoices.find((voice) => voice.lang.split("-")[0] === language.split("-")[0]);
  if (!voice) return false;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = voice.lang;
  utterance.voice = voice;
  utterance.rate = 1;
  utterance.onend = () => {
    if(generation===speechGeneration) onEnd?.();
  };
  utterance.onerror = (event) => {
    if(generation!==speechGeneration) return;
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
  speechGeneration++;
  if (!synthesisSupported()) return;
  window.speechSynthesis.cancel();
}
