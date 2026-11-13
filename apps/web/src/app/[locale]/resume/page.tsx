"use client";

import { useState, useRef, useEffect } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { StepIndicator } from "@/components/ui/step-indicator";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ArrowRight, FileText, Save, Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { trackPageView, trackPageLeave, track } from "@/lib/tracker";
import { VoiceInputButton } from "@/components/ui/voice-input-button";
import { UPLOAD_ACCEPT } from "@/lib/upload-constants";
import { parseUploadFile } from "@/lib/upload-client";
import { attachResumeIdConfirmed, ensureLegacyPersonalDraftsMigrated, loadDesktopDrafts, saveDesktopDraft, saveDesktopDraftConfirmed } from "@/lib/desktop-drafts-client";
import { getDesktopBridge } from "@/lib/desktop-bridge";

const STORAGE_KEY = "mianjingbao_resume_text";
const ID_KEY = "mianjingbao_resume_id";
const MAX_CHARS = 15000;

export default function ResumePage() {
  const t = useTranslations("resumeInput");
  const router = useRouter();
  const [text, setText] = useState("");
  const [saved, setSaved] = useState(false);
  const editRevision = useRef(0);
  const resumeId = useRef("");
  const updateDraft = (value: string) => {
    editRevision.current += 1;
    setText(value);
    setSaved(false);
    resumeId.current = "";
    if (!getDesktopBridge()) {
      try {
        localStorage.setItem(STORAGE_KEY, value);
        localStorage.removeItem(ID_KEY);
      } catch {}
    }
    void saveDesktopDraft({ resumeText: value, resumeId: "" });
  };
  // Hydration 安全：草稿在挂载后异步读取；桌面模式以本机 SQLite 草稿为准。
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(async () => {
      await ensureLegacyPersonalDraftsMigrated().catch(() => {});
      let local = "";
      let localId = "";
      if (!getDesktopBridge()) {
        try {
          local = localStorage.getItem(STORAGE_KEY) || "";
          localId = localStorage.getItem(ID_KEY) || "";
        } catch {}
      }
      const drafts = await loadDesktopDrafts();
      if (cancelled || editRevision.current !== 0) return;
      if (typeof drafts?.resumeText === "string") {
        setText(drafts.resumeText);
        resumeId.current = drafts.resumeId ?? "";
        if (!getDesktopBridge()) {
          try { localStorage.setItem(STORAGE_KEY, drafts.resumeText); } catch {}
        }
        setSaved(Boolean(drafts.resumeId));
        return;
      }
      if (getDesktopBridge() && drafts) {
        // SQLite answered with an empty draft: it is authoritative for this library.
        setText("");
        resumeId.current = "";
        setSaved(false);
        return;
      }
      if (getDesktopBridge()) {
        // The draft API is temporarily unavailable: keep legacy text visible without rewriting it.
        try {
          local = localStorage.getItem(STORAGE_KEY) || "";
          localId = localStorage.getItem(ID_KEY) || "";
        } catch {}
      }
      setText(local);
      // A failed draft read may display the old cache, but its ID is not trusted.
      resumeId.current = drafts ? localId : "";
      setSaved(Boolean(drafts && localId));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<{ name: string; chars: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { trackPageView("resume"); return () => { trackPageLeave("resume"); }; }, []);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    try {
      const parsed = await parseUploadFile(file);
      updateDraft(parsed.text);
      setUploadedFile({ name: parsed.filename, chars: parsed.chars });
      toast.success(t("uploadSuccess", { name: parsed.filename, count: parsed.chars }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("uploadFailed"));
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const handleSave = async () => {
    if (!text.trim()) {
      toast.error(t("emptyError"));
      return;
    }
    if (text.length > MAX_CHARS) {
      toast.error(t("tooLongError", { max: MAX_CHARS }));
      return;
    }

    track("start_input");
    setSaving(true);
    const revision = editRevision.current;
    try {
      if (!getDesktopBridge()) localStorage.setItem(STORAGE_KEY, text);
      await saveDesktopDraftConfirmed({ resumeText: text });

      const res = await fetch("/api/resume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: t("title"), content: text }),
      });
      const json = await res.json();
      const savedResume = json.data?.resume || json.resume;
      if (!savedResume) {
        toast.error(t("saveFailed"));
        return;
      }
      // A response that arrives after another edit must not write its old ID back.
      if (revision !== editRevision.current) return;
      if (!await attachResumeIdConfirmed(savedResume.id, text)) return;
      resumeId.current = savedResume.id;
      if (!getDesktopBridge()) localStorage.setItem(ID_KEY, savedResume.id);
      setSaved(true);
      toast.success(t("saved"));
    } catch {
      toast.error(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleNext = async () => {
    if (!text.trim()) {
      toast.error(t("emptyError"));
      return;
    }
    if (text.length > MAX_CHARS) {
      toast.error(t("tooLongError", { max: MAX_CHARS }));
      return;
    }

    const desktop = Boolean(getDesktopBridge());
    if (!desktop) localStorage.setItem(STORAGE_KEY, text);
    void saveDesktopDraft({ resumeText: text });
    router.push("/jd");

    if (!resumeId.current) {
      const revision = editRevision.current;
      try {
        const res = await fetch("/api/resume", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: t("title"), content: text }),
        });
        const json = await res.json();
        const savedResume = json.data?.resume || json.resume;
        if (savedResume && revision === editRevision.current && (desktop || localStorage.getItem(STORAGE_KEY) === text)) {
          if (await attachResumeIdConfirmed(savedResume.id, text)) {
            resumeId.current = savedResume.id;
            if (!desktop) localStorage.setItem(ID_KEY, savedResume.id);
          }
        }
      } catch {
        // 分析仍可使用已写入本地的草稿。
      }
    }
  };

  return (
    <div className="flex flex-col min-h-screen bg-background">
      <Header />
      <main className="workspace-page workspace-document">
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />
        <StepIndicator currentStep={1} />

        <section className="max-w-[820px] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept={UPLOAD_ACCEPT}
                onChange={handleFileUpload}
                className="hidden"
              />
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
              >
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
                {uploading ? t("uploadingFile") : t("uploadTxt")}
              </Button>
              <VoiceInputButton
                onResult={(transcript) => updateDraft(text + transcript)}
                size="sm"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {uploadedFile && <span className="max-w-[220px] truncate">{uploadedFile.name} · {t("recognizedChars", { count: uploadedFile.chars })}</span>}
              <span>{t("charCount", { count: text.length })}</span>
            </div>
          </div>

          <Textarea
            placeholder={t("placeholder")}
            value={text}
            onChange={(e) => updateDraft(e.target.value)}
            aria-label={t("title")} className="min-h-[320px] resize-y rounded-md bg-transparent px-4 py-3 text-sm leading-7 shadow-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-muted-foreground">{t("supportedFormats")}</span>
            <div className="workspace-controls">
              <Button variant="outline" className="gap-1.5" onClick={handleSave} disabled={saving}>
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <CheckCircle2 className="w-4 h-4 text-[color:var(--success)]" /> : <Save className="w-4 h-4" />}
                {saving ? t("save") + "..." : t("save")}
              </Button>
              <Button className="gap-1.5" onClick={handleNext} disabled={saving || uploading}>
                {t("nextStep")}
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
