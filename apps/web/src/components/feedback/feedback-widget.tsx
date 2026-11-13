"use client";

import { useState } from "react";
import { ThumbsUp, ThumbsDown, MessageSquare, ClipboardCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { track } from "@/lib/tracker";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { APP_VERSION, saveFeedback } from "@/lib/gray";

export function FeedbackWidget() {
  const t = useTranslations("feedback");
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [understood, setUnderstood] = useState<boolean | null>(null);
  const [useful, setUseful] = useState<boolean | null>(null);
  const [continueUse, setContinueUse] = useState<boolean | null>(null);
  const [bestFeature, setBestFeature] = useState("");
  const [worstFeature, setWorstFeature] = useState("");

  const features = [
    t("featureAnalysis"),
    t("featureTraining"),
    t("featureMock"),
    t("featureHistory"),
    t("featureGrowth"),
  ];

  const handleSubmit = async () => {
    const payload = {
      understood: understood === true,
      useful: useful === true,
      continueUse: continueUse === true,
      bestFeature,
      worstFeature,
      sourcePage: window.location.pathname,
      version: APP_VERSION,
    };

    saveFeedback({
      ts: Date.now(),
      understood: payload.understood,
      useful: payload.useful,
      continueUse: payload.continueUse,
      bestFeature: payload.bestFeature,
      worstFeature: payload.worstFeature,
    });

    try {
      await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {}

    track("submit_feedback", {
      understood: understood === true ? 1 : 0,
      useful: useful === true ? 1 : 0,
      continueUse: continueUse === true ? 1 : 0,
    });

    toast.success(t("thanks"));
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-9 items-center gap-2 rounded-md text-sm text-foreground hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
      >
        <MessageSquare className="size-4" aria-hidden="true" />
        {t("title")}
      </button>
    );
  }

  return (
    <div className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-4 right-4 z-50 max-h-[calc(100vh-2rem)] overflow-y-auto rounded-2xl border border-border bg-background p-5 shadow-xl sm:left-auto sm:right-6 sm:bottom-6 sm:w-80">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="w-4 h-4 text-primary" />
          <span className="text-sm font-semibold">{t("title")}</span>
        </div>
        <button onClick={() => setOpen(false)} className="text-muted-foreground hover:text-foreground">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex items-center justify-center gap-1.5 mb-4">
        {[0, 1, 2, 3, 4].map((s) => (
          <div key={s} className={`h-1 rounded-full transition-all ${s === step ? "w-6 bg-primary" : s < step ? "w-1.5 bg-primary/40" : "w-1.5 bg-muted/30"}`} />
        ))}
      </div>

      {step === 0 && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("q1")}</p>
          <div className="flex gap-2">
            <button
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm rounded-xl transition-all ${understood === true ? "bg-primary/10 text-primary font-medium" : "bg-muted/20 text-muted-foreground hover:bg-muted/30"}`}
              onClick={() => setUnderstood(true)}
            >
              <ThumbsUp className="w-3.5 h-3.5" /> {t("yes")}
            </button>
            <button
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm rounded-xl transition-all ${understood === false ? "bg-red-500/10 text-red-500 font-medium" : "bg-muted/20 text-muted-foreground hover:bg-muted/30"}`}
              onClick={() => setUnderstood(false)}
            >
              <ThumbsDown className="w-3.5 h-3.5" /> {t("no")}
            </button>
          </div>
          <Button size="sm" className="w-full rounded-lg" disabled={understood === null} onClick={() => setStep(1)}>
            {t("next")}
          </Button>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("q2")}</p>
          <div className="flex gap-2">
            <button
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm rounded-xl transition-all ${useful === true ? "bg-primary/10 text-primary font-medium" : "bg-muted/20 text-muted-foreground hover:bg-muted/30"}`}
              onClick={() => setUseful(true)}
            >
              <ThumbsUp className="w-3.5 h-3.5" /> {t("yes")}
            </button>
            <button
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm rounded-xl transition-all ${useful === false ? "bg-red-500/10 text-red-500 font-medium" : "bg-muted/20 text-muted-foreground hover:bg-muted/30"}`}
              onClick={() => setUseful(false)}
            >
              <ThumbsDown className="w-3.5 h-3.5" /> {t("no")}
            </button>
          </div>
          <Button size="sm" className="w-full rounded-lg" disabled={useful === null} onClick={() => setStep(2)}>
            {t("next")}
          </Button>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("q3")}</p>
          <div className="flex gap-2">
            <button
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm rounded-xl transition-all ${continueUse === true ? "bg-primary/10 text-primary font-medium" : "bg-muted/20 text-muted-foreground hover:bg-muted/30"}`}
              onClick={() => setContinueUse(true)}
            >
              <ThumbsUp className="w-3.5 h-3.5" /> {t("yes")}
            </button>
            <button
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-sm rounded-xl transition-all ${continueUse === false ? "bg-red-500/10 text-red-500 font-medium" : "bg-muted/20 text-muted-foreground hover:bg-muted/30"}`}
              onClick={() => setContinueUse(false)}
            >
              <ThumbsDown className="w-3.5 h-3.5" /> {t("no")}
            </button>
          </div>
          <Button size="sm" className="w-full rounded-lg" disabled={continueUse === null} onClick={() => setStep(3)}>
            {t("next")}
          </Button>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("q4")}</p>
          <div className="flex flex-wrap gap-1.5">
            {features.map((f) => (
              <button
                key={f}
                onClick={() => setBestFeature(f)}
                className={`text-xs px-2.5 py-1 rounded-lg transition-colors ${
                  bestFeature === f ? "bg-primary text-white" : "bg-muted/30 text-muted-foreground hover:bg-muted/50"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <Button size="sm" className="w-full rounded-lg" disabled={!bestFeature} onClick={() => setStep(4)}>
            {t("next")}
          </Button>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("q5")}</p>
          <div className="flex flex-wrap gap-1.5">
            {features.map((f) => (
              <button
                key={f}
                onClick={() => setWorstFeature(f)}
                className={`text-xs px-2.5 py-1 rounded-lg transition-colors ${
                  worstFeature === f ? "bg-red-500 text-white" : "bg-muted/30 text-muted-foreground hover:bg-muted/50"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <Button size="sm" className="w-full rounded-lg" disabled={!worstFeature} onClick={handleSubmit}>
            {t("submit")}
          </Button>
        </div>
      )}
    </div>
  );
}
