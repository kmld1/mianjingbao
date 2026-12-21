import { useEffect, useRef, useState } from "react";
import { Mic, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import {
  createRecognition,
  nativeSpeech,
  recognitionSupported,
  speak,
  stopSpeaking,
  synthesisSupported,
  type RecognitionHandle,
} from "@/voice/speech";

// Consent is session-only, independent for input, local dictation and output.
const consent = new Set<string>();

function useAudioStop(stop:()=>void) {
  const callback=useRef(stop);
  callback.current=stop;
  useEffect(()=>{
    const halt=()=>callback.current();
    const hidden=()=>{if(document.hidden) halt();};
    window.addEventListener("mjb:stop-audio",halt);
    window.addEventListener("blur",halt);
    document.addEventListener("visibilitychange",hidden);
    return ()=>{
      window.removeEventListener("mjb:stop-audio",halt);
      window.removeEventListener("blur",halt);
      document.removeEventListener("visibilitychange",hidden);
      halt();
    };
  },[]);
}

export interface VoiceInputProps {
  locale: string;
  disabled?: boolean;
  onTranscript: (text: string) => void;
}

/**
 * 语音输入：首次使用展示接收方/联网提示；不支持时按钮禁用并说明原因。
 */
export function VoiceInput({ locale, disabled, onTranscript }: VoiceInputProps) {
  const { t } = useI18n();
  const supported = recognitionSupported();
  const [consentOpen, setConsentOpen] = useState(false);
  const local=nativeSpeech();
  const key=local?"dictation":"browser";
  const [listening, setListening] = useState(false);
  const [phase,setPhase]=useState<"starting"|"active"|"finishing">("active");
  const next=useRef(onTranscript);
  next.current=onTranscript;
  const [error, setError] = useState<string | null>(null);
  const handleRef = useRef<RecognitionHandle | null>(null);

  const abort=()=>{
    handleRef.current?.abort();
    handleRef.current=null;
    setListening(false);
  };
  useAudioStop(abort);
  useEffect(()=>{if(disabled) abort();},[disabled]);

  const begin = () => {
    if (disabled || handleRef.current) return;
    setError(null);
    setPhase("starting");
    const end = () => {
      handleRef.current?.abort();
      handleRef.current = null;
      setListening(false);
    };
    try {
      const handle = createRecognition(locale, {
        onFinal: (text)=>next.current(text),
        onStarted: ()=>setPhase("active"),
        onError: (code) => {
          const known=["not-allowed","no-speech","audio-capture","network","aborted","start_failed"];
          setError(t(code==="unavailable"?"desktop.micUnavailable":local && code==="not-allowed"?"desktop.micDenied":
            "voice.error_"+(known.includes(code)?code:"unknown")));
          end();
        },
        onEnd: end,
      });
      if (!handle) {
        setError(t("voice.unsupported"));
        return;
      }
      handleRef.current = handle;
      if (handle.start() && handleRef.current === handle) setListening(true);
    } catch {
      end();
      setError(t("voice.error_start_failed"));
    }
  };

  const toggle = () => {
    if (listening) {
      if(phase!=="active") {abort();return;}
      setPhase("finishing");
      handleRef.current?.stop();
      return;
    }
    if (!consent.has(key)) {
      setConsentOpen(true);
      return;
    }
    begin();
  };

  return (
    <span className="mjb-voice-control">
      <Button
        variant="ghost"
        size="sm"
        leadingIcon={listening ? <Square size={14} aria-hidden /> : <Mic size={14} aria-hidden />}
        disabled={disabled || !supported}
        onClick={toggle}
        title={supported ? undefined : t("voice.unsupported")}
      >
        {listening ? t(phase==="active"?"voice.stopInput":"common.cancel") : t("voice.startInput")}
      </Button>
      {listening && phase!=="active" && <span className="mjb-note" role="status">{t(phase==="starting"?"desktop.micWait":"desktop.micFinish")}</span>}
      {!supported && <span className="mjb-business-muted">{t("voice.unsupported")}</span>}
      {error && <span className="mjb-business-muted" role="alert">{error}</span>}
      <Dialog
        open={consentOpen}
        onClose={() => setConsentOpen(false)}
        title={t("voice.consentTitle")}
        description={t(local?"desktop.micNotice":"desktop.voiceBrowserHint")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConsentOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                consent.add(key);
                setConsentOpen(false);
                begin();
              }}
            >
              {t("voice.consentAllow")}
            </Button>
          </>
        }
      >
        <p className="mjb-business-muted">{t(local?"desktop.micHint":"voice.consentDetail")}</p>
      </Dialog>
    </span>
  );
}

export interface VoiceOutputProps {
  locale: string;
  text: string;
  disabled?: boolean;
}

/** 语音输出：只朗读用户当前看到的文本，不发送到任何外部服务。 */
export function VoiceOutput({ locale, text, disabled }: VoiceOutputProps) {
  const { t } = useI18n();
  const supported = synthesisSupported();
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState(false);

  const [consentOpen,setConsentOpen]=useState(false);
  const current=useRef(0);
  const stop=()=>{current.current++;stopSpeaking();setSpeaking(false);};
  useAudioStop(stop);
  useEffect(()=>{if(disabled) stop();},[disabled]);
  const play=async()=>{
    const ticket=++current.current;
    setSpeaking(true);
    setError(false);
    const started=await speak(text,locale,()=>setSpeaking(false),()=>setError(true));
    if(current.current===ticket && !started) {setSpeaking(false);setError(true);}
  };
  const toggle=()=>{
    if(speaking) stop();
    else if(!consent.has("output")) setConsentOpen(true);
    else void play();
  };

  return (
    <span className="mjb-voice-control">
    <Button
      variant="ghost"
      size="sm"
      leadingIcon={<Volume2 size={14} aria-hidden />}
      disabled={disabled || !supported || !text.trim()}
      onClick={toggle}
      title={supported ? undefined : t("voice.outputUnsupported")}
    >
      {speaking ? t("voice.stopOutput") : t("voice.startOutput")}
    </Button>
    <Dialog open={consentOpen} title={t("desktop.voiceTTS")} description={t("desktop.ttsHint")}
      onClose={()=>setConsentOpen(false)} footer={<>
        <Button onClick={()=>setConsentOpen(false)}>{t("common.cancel")}</Button>
        <Button variant="primary" onClick={()=>{consent.add("output");setConsentOpen(false);void play();}}>
          {t("desktop.ttsStart")}
        </Button>
      </>}/>
    {error && <span role="alert" className="mjb-business-muted">{t("voice.localOutputError")}</span>}
    </span>
  );
}
