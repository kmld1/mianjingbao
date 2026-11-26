import { useEffect, useRef, useState } from "react";
import { Mic, Square, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import {
  createRecognition,
  recognitionSupported,
  speak,
  stopSpeaking,
  synthesisSupported,
  type RecognitionHandle,
} from "@/voice/speech";

const CONSENT_KEY = "mjb.voice.inputConsent";

function hasConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberConsent(): void {
  try {
    localStorage.setItem(CONSENT_KEY, "1");
  } catch {
    // Consent still applies to this session when storage is unavailable.
  }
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
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleRef = useRef<RecognitionHandle | null>(null);

  useEffect(() => {
    return () => {
      handleRef.current?.abort();
      handleRef.current = null;
    };
  }, []);

  const begin = () => {
    if (disabled || handleRef.current) return;
    setError(null);
    const end = () => {
      handleRef.current?.abort();
      handleRef.current = null;
      setListening(false);
    };
    try {
      const handle = createRecognition(locale, {
        onFinal: onTranscript,
        onError: (code) => {
          setError(t(`voice.error_${code}`));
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
      handleRef.current?.stop();
      return;
    }
    if (!hasConsent()) {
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
        {listening ? t("voice.stopInput") : t("voice.startInput")}
      </Button>
      {!supported && <span className="mjb-business-muted">{t("voice.unsupported")}</span>}
      {error && <span className="mjb-business-muted" role="alert">{error}</span>}
      <Dialog
        open={consentOpen}
        onClose={() => setConsentOpen(false)}
        title={t("voice.consentTitle")}
        description={t("voice.consentDescription")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConsentOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                rememberConsent();
                setConsentOpen(false);
                begin();
              }}
            >
              {t("voice.consentAllow")}
            </Button>
          </>
        }
      >
        <p className="mjb-business-muted">{t("voice.consentDetail")}</p>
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

  useEffect(() => {
    return () => stopSpeaking();
  }, []);

  const toggle = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    setError(false);
    if (speak(text, locale, () => setSpeaking(false), () => setError(true))) setSpeaking(true);
    else setError(true);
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
    {error && <span role="alert" className="mjb-business-muted">{t("voice.localOutputError")}</span>}
    </span>
  );
}
