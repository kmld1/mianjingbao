"use client";

import { useState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { StepIndicator } from "@/components/ui/step-indicator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Save, ArrowRight, Loader2, CheckCircle2, FileText } from "lucide-react";
import { toast } from "sonner";
import { trackPageView, trackPageLeave, track } from "@/lib/tracker";
import { JOB_OPTIONS } from "@/lib/types";
import { VoiceInputButton } from "@/components/ui/voice-input-button";
import { UPLOAD_ACCEPT } from "@/lib/upload-constants";
import { parseUploadFile } from "@/lib/upload-client";
import { attachJdIdConfirmed, ensureLegacyPersonalDraftsMigrated, loadDesktopDrafts, saveDesktopDraft, saveDesktopDraftConfirmed } from "@/lib/desktop-drafts-client";
import { getDesktopBridge } from "@/lib/desktop-bridge";

const STORAGE_KEY = "mianjingbao_jd_content";
const ID_KEY = "mianjingbao_jd_id";

interface JDData {
  company: string;
  position: string;
  location: string;
  category: string;
  content: string;
}

const EMPTY_JD: JDData = { company: "", position: "", location: "", category: "", content: "" };

export default function JDPage() {
  const t = useTranslations("jdInput");
  const router = useRouter();
  const tJobTypes = useTranslations("jobTypes");
  const [jd, setJd] = useState<JDData>(EMPTY_JD);
  const currentDraft = useRef(jd);
  const editedFields = useRef<Partial<JDData>>({});
  const editRevision = useRef(0);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<{ name: string; chars: number } | null>(null);
  const [saved, setSaved] = useState(false);
  const jdId = useRef("");
  // Hydration 安全：已保存标记与桌面草稿在挂载后异步读取
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(async () => {
      await ensureLegacyPersonalDraftsMigrated().catch(() => {});
      const desktop = Boolean(getDesktopBridge());
      let local: Partial<JDData> = {};
      let localId = "";
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) local = JSON.parse(raw) as Partial<JDData>;
        localId = localStorage.getItem(ID_KEY) || "";
      } catch {}
      const drafts = await loadDesktopDrafts();
      if (cancelled) return;
      // When SQLite answers in the desktop runtime it is authoritative for this library;
      // legacy browser text is only a fallback while the draft API is unavailable.
      const useLegacy = !desktop || drafts === null;
      const next = { ...EMPTY_JD, ...(useLegacy ? local : {}), ...drafts?.jd, ...editedFields.current };
      currentDraft.current = next;
      jdId.current = drafts ? drafts.jdId || localId : "";
      setJd(next);
      setSaved(editRevision.current === 0 && Boolean(drafts && (drafts.jdId || localId)));
      if (!desktop) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch {}
      }
      if (!desktop && drafts && !drafts.jd && Object.values(local).some(Boolean)) {
        void saveDesktopDraft({ jd: next, jdId: editRevision.current === 0 ? localId : "" });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { trackPageView("jd"); return () => { trackPageLeave("jd"); }; }, []);

  const updateField = (field: keyof JDData, value: string) => {
    editRevision.current += 1;
    editedFields.current[field] = value;
    const next = { ...currentDraft.current, [field]: value };
    currentDraft.current = next;
    setJd(next);
    setSaved(false);
    jdId.current = "";
    if (!getDesktopBridge()) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        localStorage.removeItem(ID_KEY);
      } catch {}
    }
    void saveDesktopDraft({ jd: { [field]: value }, jdId: "" });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    try {
      const parsed = await parseUploadFile(file);
      updateField("content", parsed.text);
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
    if (!jd.content.trim()) {
      toast.error(t("emptyError"));
      return;
    }

    setSaving(true);
    track("start_input");
    const revision = editRevision.current;
    try {
      if (!getDesktopBridge()) localStorage.setItem(STORAGE_KEY, JSON.stringify(jd));
      await saveDesktopDraftConfirmed({ jd });

      const res = await fetch("/api/jd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(jd),
      });
      const json = await res.json();
      const jdData = json.data?.jd || json.jd;
      if (!jdData) {
        toast.error(t("saveFailed"));
        return;
      }
      // A response that arrives after another edit must not write its old ID back.
      if (revision !== editRevision.current) return;
      if (!await attachJdIdConfirmed(jdData.id, jd.content)) return;
      jdId.current = jdData.id;
      if (!getDesktopBridge()) localStorage.setItem(ID_KEY, jdData.id);
      setSaved(true);
      toast.success(t("saved"));
    } catch {
      toast.error(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleAnalyze = async () => {
    if (!jd.content.trim()) {
      toast.error(t("emptyError"));
      return;
    }

    const desktop = Boolean(getDesktopBridge());
    if (!desktop) localStorage.setItem(STORAGE_KEY, JSON.stringify(jd));
    void saveDesktopDraft({ jd });
    router.push("/analysis");

    if (!jdId.current) {
      const revision = editRevision.current;
      try {
        const res = await fetch("/api/jd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(jd),
        });
        const json = await res.json();
        const jdData = json.data?.jd || json.jd;
        if (jdData && revision === editRevision.current && (desktop || localStorage.getItem(STORAGE_KEY) === JSON.stringify(jd))) {
          if (await attachJdIdConfirmed(jdData.id, jd.content)) {
            jdId.current = jdData.id;
            if (!desktop) localStorage.setItem(ID_KEY, jdData.id);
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
        <StepIndicator currentStep={2} />

        <section className="max-w-[820px] space-y-3">
          <div className="grid grid-cols-1 gap-3 border-b border-border pb-4 sm:grid-cols-2">
            <Input aria-label={t("companyPlaceholder")} placeholder={t("companyPlaceholder")} value={jd.company} onChange={(e) => updateField("company", e.target.value)} />
            <Input aria-label={t("positionPlaceholder")} placeholder={t("positionPlaceholder")} value={jd.position} onChange={(e) => updateField("position", e.target.value)} />
            <Input aria-label={t("locationPlaceholder")} placeholder={t("locationPlaceholder")} value={jd.location} onChange={(e) => updateField("location", e.target.value)} />
            <Select value={jd.category} onValueChange={(v) => updateField("category", v ?? "")}>
              <SelectTrigger className="w-full" aria-label={t("categoryLabel")}>
                <SelectValue placeholder={t("categoryLabel")} />
              </SelectTrigger>
              <SelectContent>
                {JOB_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {tJobTypes(opt.value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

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
                {uploading ? t("uploadingFile") : t("uploadFile")}
              </Button>
              <VoiceInputButton
                onResult={(transcript) => updateField("content", jd.content + transcript)}
                size="sm"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {uploadedFile && <span className="max-w-[220px] truncate">{uploadedFile.name} · {t("recognizedChars", { count: uploadedFile.chars })}</span>}
              <span>{t("charCount", { count: jd.content.length })}</span>
            </div>
          </div>

          <Textarea
            placeholder={t("contentPlaceholder")}
            value={jd.content}
            onChange={(e) => updateField("content", e.target.value)}
            aria-label={t("title")} className="min-h-[320px] resize-y rounded-md bg-transparent px-4 py-3 text-sm leading-7 shadow-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-muted-foreground">{t("supportedFormats")}</span>
            <div className="workspace-controls">
              <Button variant="outline" className="gap-1.5" onClick={handleSave} disabled={saving}>
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <CheckCircle2 className="w-4 h-4 text-[color:var(--success)]" /> : <Save className="w-4 h-4" />}
                {saving ? t("save") + "..." : t("save")}
              </Button>
              <Button className="gap-1.5" onClick={handleAnalyze} disabled={saving || uploading}>
                {t("startAnalysis")}
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
