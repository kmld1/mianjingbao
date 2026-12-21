import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCoach, selectCase, refreshCoach } from "@/coach/use-coach";
import { EvidenceLinks } from "@/coach/recommendation";
import { draftRegistry } from "@/app/draft-registry";
import { DraftWriteQueue } from "./draft-write-queue";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { DataTable } from "@/components/ui/data-table";
import { ModelSetupNotice } from "@/components/business/model-source-field";
import { Input, Select } from "@/components/ui/input";
import { List } from "@/components/ui/list";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { localizedError, useI18n } from "@/i18n";
import { caseStageLabel, statusLabel } from "@/i18n/labels";
import {
  businessIpc,
  extendedIpc,
  isTauri,
  type AiSettings,
  type Analysis,
  type AnalysisSummary,
  type JobDescriptionSummary,
  type PreparationCase,
  type ResumeSummary,
} from "@/services/ipc";

type Tab = "resumes" | "jds" | "cases" | "analysis";

interface CaseEditorState {
  id?: string;
  company: string;
  role: string;
  status: string;
  currentStage: string;
  resumeId: string;
  jdId: string;
  updatedAt?: string;
}

const emptyCase = (): CaseEditorState => ({
  company: "",
  role: "",
  status: "active",
  currentStage: "analysis",
  resumeId: "",
  jdId: "",
});

interface PerQuestionView {
  question: string;
  assessment: string;
  suggestion: string;
  score?: number;
}

/** 兼容历史数据：只读取已识别的字段，未知条目跳过而不是伪造内容。 */
interface DrillView {
  title: string;
  detail: string;
  question: string;
}

/** 分析钻练只读取已识别字段；不把未知结构伪装成可执行任务。 */
function drillItems(value: unknown): DrillView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const text = (key: string) =>
      typeof record[key] === "string" && String(record[key]).trim()
        ? String(record[key]).trim()
        : "";
    const title = text("focus") || text("title") || text("exercise") || text("action") || text("topic");
    if (!title) return [];
    return [
      {
        title,
        detail: text("suggestion") || text("description") || text("why") || text("reason"),
        question: text("question") || text("prompt"),
      },
    ];
  });
}

function perQuestionItems(value: unknown): PerQuestionView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const question = typeof record.question === "string" ? record.question.trim() : "";
    if (!question) return [];
    const text = (key: string) =>
      typeof record[key] === "string" ? (record[key] as string) : "";
    const score = typeof record.score === "number" ? record.score : undefined;
    return [{
      question,
      assessment: text("assessment") || text("diagnosis"),
      suggestion: text("suggestion") || text("improvement"),
      score,
    }];
  });
}

interface EditorState {
  importId?: string;
  kind: "resume" | "jd";
  id?: string;
  title: string;
  content: string;
  company: string;
  position: string;
  location: string;
  category: string;
  isDefault?: boolean;
  updatedAt?: string;
}

const emptyResume = (): EditorState => ({
  kind: "resume",
  title: "",
  content: "",
  company: "",
  position: "",
  location: "",
  category: "general",
});

const emptyJd = (): EditorState => ({
  kind: "jd",
  title: "",
  content: "",
  company: "",
  position: "",
  location: "",
  category: "backend",
});

function draftEntity(editor: EditorState): string {
  return editor.id ?? editor.importId ?? "new";
}

function errorMessage(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

export function RolePreparationPage() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const coach = useCoach();
  const [drag, setDrag] = useState(false);
  const [tab, setTab] = useState<Tab>("resumes");
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [resumes, setResumes] = useState<ResumeSummary[]>([]);
  const [jds, setJds] = useState<JobDescriptionSummary[]>([]);
  const [cases, setCases] = useState<PreparationCase[]>([]);
  const [analyses, setAnalyses] = useState<AnalysisSummary[]>([]);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [draftNotice, setDraftNotice] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: "resume" | "jd" | "case";
    id: string;
    title: string;
  } | null>(null);
  const [caseEditor, setCaseEditor] = useState<CaseEditorState | null>(null);
  const [caseSaving, setCaseSaving] = useState(false);
  const [caseFormError, setCaseFormError] = useState<string | null>(null);

  const [selectedResume, setSelectedResume] = useState("");
  const [selectedJd, setSelectedJd] = useState("");
  const [selectedProvider, setSelectedProvider] = useState("");
  const [running, setRunning] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [drillBusy, setDrillBusy] = useState<string | null>(null);
  const [drillError, setDrillError] = useState<string | null>(null);
  const [importKind, setImportKind] = useState<"resume" | "jd">("resume");
  const [importBusy, setImportBusy] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setError(t("errors.notInDesktop"));
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [resumeList, jdList, caseList, analysisList, settings] = await Promise.all([
        businessIpc.resumes.list({ includeDeleted }),
        businessIpc.jobDescriptions.list({ includeDeleted }),
        businessIpc.cases.list({ includeDeleted }),
        businessIpc.analyses.list(),
        businessIpc.ai.settings(),
      ]);
      setResumes(resumeList);
      setJds(jdList);
      setCases(caseList);
      setAnalyses(analysisList);
      setAiSettings(settings);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, t("business.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [includeDeleted, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!resumes.some(r => r.id === selectedResume && !r.deletedAt)) setSelectedResume(resumes.find(r => !r.deletedAt)?.id || "");
    if (!jds.some(j => j.id === selectedJd && !j.deletedAt)) setSelectedJd(jds.find(j => !j.deletedAt)?.id || "");
    if (!selectedProvider && aiSettings?.providers.length) {
      setSelectedProvider(aiSettings.activeProvider ?? aiSettings.providers[0].providerId);
    }
  }, [resumes, jds, aiSettings, selectedResume, selectedJd, selectedProvider]);

  /* ------------------------------------------------------------ 编辑器 */

  const queue = useRef<DraftWriteQueue<EditorState> | null>(null);
  const opening = useRef(false);
  const committing = useRef(false);
  const draftTimer = useRef<number | undefined>(undefined);

  const restoreEditor = async (base: EditorState) => {
    const { kind } = base;
    const entity = draftEntity(base);
    const draft = await businessIpc.drafts.get(kind, entity);
    const content = draft?.content;
    const restored = { ...base };
    for (const field of ["title", "content", "company", "position", "location", "category"] as const) {
      if (typeof content?.[field] === "string") restored[field] = content[field];
    }
    queue.current = new DraftWriteQueue(restored, draft?.version, async (value, version) => {
      const { title, content, company, position, location, category } = value;
      const saved = await businessIpc.drafts.save(
        kind, entity, { title, content, company, position, location, category }, version,
      );
      return saved.version;
    });
    setDraftNotice(Boolean(draft));
    setFormError(null);
    setEditor(restored);
  };

  const openEditor = async (kind: "resume" | "jd", id?: string) => {
    if (opening.current || queue.current) return;
    opening.current = true;
    try {
      if (!id) {
        await restoreEditor(kind === "resume" ? emptyResume() : emptyJd());
      } else if (kind === "resume") {
        const resume = await businessIpc.resumes.get(id);
        await restoreEditor({
          ...emptyResume(), id, title: resume.title, content: resume.content,
          isDefault: resume.isDefault, updatedAt: resume.updatedAt,
        });
      } else {
        const jd = await businessIpc.jobDescriptions.get(id);
        await restoreEditor({
          ...emptyJd(), id, title: jd.position, content: jd.content, company: jd.company,
          position: jd.position, location: jd.location ?? "", category: jd.category, updatedAt: jd.updatedAt,
        });
      }
    } catch (caught) {
      setError(errorMessage(caught, t("business.loadFailed")));
    } finally {
      opening.current = false;
    }
  };

  const openNew = (kind: EditorState["kind"]) => void openEditor(kind);

  const toBase64 = (buffer: ArrayBuffer): string => {
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    let binary = "";
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  };

  const importFile = async (file: File, kind = importKind) => {
    if (importBusy || queue.current || opening.current) return;
    if (file.size > 10 * 1024 * 1024) {
      setFormError(t("desktop.theFileLimitIs10"));
      return;
    }
    opening.current = true;
    setImportBusy(true);
    setImportNotice(null);
    setFormError(null);
    try {
      const bytes = await file.arrayBuffer();
      const parsed = await businessIpc.importFile.bytes(file.name, toBase64(bytes));
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const importId = "import-" + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
      const title = parsed.fileName.replace(/\.[^.]+$/, "") || parsed.fileName;
      await restoreEditor(
        kind === "resume"
          ? { ...emptyResume(), importId, title, content: parsed.text }
          : { ...emptyJd(), importId, title, position: title, content: parsed.text },
      );
      if (parsed.truncated) setImportNotice(t("business.importTruncated"));
    } catch (caught) {
      setFormError(errorMessage(caught, t("business.importFailed")));
    } finally {
      opening.current = false;
      setImportBusy(false);
    }
  };

  const pickImport = (kind: "resume" | "jd") => {
    setImportKind(kind);
    setImportNotice(null);
    fileInputRef.current?.click();
  };
  const openEdit = (kind: EditorState["kind"], id: string) => void openEditor(kind, id);
  const editorOpen = Boolean(editor);
  useLayoutEffect(() => {
    if (!editorOpen) return;
    const flush = async () => {
      if (committing.current) return { status: "blocked" } as const;
      window.clearTimeout(draftTimer.current);
      const wrote = await queue.current?.flush();
      return {status: wrote ? "saved" : "clean"} as const;
    };
    const unregister = draftRegistry.register("section:analysis", flush);
    const leaving = draftRegistry.register("section:preparation", flush);
    return () => {
      window.clearTimeout(draftTimer.current);
      unregister();
      leaving();
    };
  }, [editorOpen]);

  const changeEditor = (value: EditorState) => {
    if (committing.current) return;
    queue.current?.update(value);
    setEditor(value);
    window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => {
      void queue.current?.flush().catch((caught) => {
        setFormError(errorMessage(caught, t("business.saveFailed")));
      });
    }, 700);
  };

  const closeEditor = async () => {
    if (committing.current) return;
    try {
      window.clearTimeout(draftTimer.current);
      await queue.current?.flush();
      if (committing.current) return;
      queue.current = null;
      setEditor(null);
    } catch (caught) {
      setFormError(errorMessage(caught, t("business.saveFailed")));
    }
  };

  const saveEditor = async () => {
    if (!editor || committing.current) return;
    setFormError(null);
    if (editor.kind === "resume" && (!editor.title.trim() || !editor.content.trim())) {
      setFormError(t("business.needSelection"));
      return;
    }
    if (
      editor.kind === "jd" &&
      (!editor.company.trim() || !editor.position.trim() || !editor.content.trim())
    ) {
      setFormError(t("business.needSelection"));
      return;
    }
    committing.current = true;
    setSaving(true);
    window.clearTimeout(draftTimer.current);
    try {
      await queue.current?.flush();
      if (editor.kind === "resume") {
        if (editor.id) {
          await businessIpc.resumes.update({
            id: editor.id,
            title: editor.title,
            content: editor.content,
            isDefault: editor.isDefault ?? false,
            expectedUpdatedAt: editor.updatedAt ?? null,
          });
        } else {
          const created = await businessIpc.resumes.create({
            title: editor.title,
            content: editor.content,
            isDefault: resumes.length === 0,
          });
          setSelectedResume(created.id);
        }
      } else if (editor.id) {
        await businessIpc.jobDescriptions.update({
          id: editor.id,
          company: editor.company,
          position: editor.position,
          location: editor.location || null,
          category: editor.category || "general",
          content: editor.content,
          expectedUpdatedAt: editor.updatedAt ?? null,
        });
      } else {
        const created = await businessIpc.jobDescriptions.create({
          company: editor.company,
          position: editor.position,
          location: editor.location || null,
          category: editor.category || "general",
          content: editor.content,
        });
        setSelectedJd(created.id);
      }
      const draftVersion = queue.current?.persistedVersion;
      queue.current = null;
      setEditor(null);
      await load();
      if (draftVersion !== undefined) {
        try {
          await businessIpc.drafts.discard(editor.kind, draftEntity(editor), draftVersion);
        } catch (caught) {
          setError(errorMessage(caught, t("business.saveFailed")));
        }
      }
    } catch (caught) {
      setFormError(errorMessage(caught, t("business.saveFailed")));
    } finally {
      committing.current = false;
      setSaving(false);
    }
  };

  const removeItem = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.kind === "resume") await businessIpc.resumes.remove(deleteTarget.id);
      else if (deleteTarget.kind === "jd") await businessIpc.jobDescriptions.remove(deleteTarget.id);
      else await businessIpc.cases.remove(deleteTarget.id);
      setDeleteTarget(null);
      await load();
    } catch (caught) {
      setError(errorMessage(caught, t("business.saveFailed")));
    }
  };

  const restoreItem = async (kind: "resume" | "jd" | "case", id: string) => {
    try {
      if (kind === "resume") await businessIpc.resumes.restore(id);
      else if (kind === "jd") await businessIpc.jobDescriptions.restore(id);
      else await businessIpc.cases.restore(id);
      await load();
    } catch (caught) {
      setError(errorMessage(caught, t("business.saveFailed")));
    }
  };

  const saveCase = async () => {
    if (!caseEditor || caseSaving) return;
    setCaseFormError(null);
    if (!caseEditor.company.trim() || !caseEditor.role.trim()) {
      setCaseFormError(t("business.caseNeedFields"));
      return;
    }
    setCaseSaving(true);
    try {
      if (caseEditor.id) {
        await businessIpc.cases.update({
          id: caseEditor.id,
          resumeId: caseEditor.resumeId || null,
          jdId: caseEditor.jdId || null,
          company: caseEditor.company,
          role: caseEditor.role,
          status: caseEditor.status,
          currentStage: caseEditor.currentStage,
          expectedUpdatedAt: caseEditor.updatedAt ?? null,
        });
      } else {
        const created = await businessIpc.cases.create({
          resumeId: caseEditor.resumeId || null,
          jdId: caseEditor.jdId || null,
          company: caseEditor.company,
          role: caseEditor.role,
        });
        await selectCase(created.id);
      }
      setCaseEditor(null);
      refreshCoach();
      await load();
    } catch (caught) {
      setCaseFormError(errorMessage(caught, t("business.saveFailed")));
    } finally {
      setCaseSaving(false);
    }
  };

  /* ------------------------------------------------------------ 分析 */

  const runAnalysis = async () => {
    if (!selectedResume || !selectedJd) {
      setAnalysisError(t("business.needSelection"));
      return;
    }
    if (!selectedProvider) {
      setAnalysisError(t("business.noProvider"));
      return;
    }
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setRequestId(id);
    setRunning(true);
    setAnalysisError(null);
    setAnalysis(null);
    setReportId(null);
    try {
      const jd = jds.find(item => item.id === selectedJd && !item.deletedAt);
      if (!jd) throw new Error(t("business.needSelection"));
      const linked = cases.filter(item => !item.deletedAt && item.resumeId === selectedResume && item.jdId === selectedJd);
      const target = linked.find(item => item.id === coach.data?.caseId) ?? linked[0] ??
        await businessIpc.cases.create({company: jd.company, role: jd.position, resumeId: selectedResume, jdId: selectedJd});
      if (!linked.length) setCases(items => [target, ...items]);
      if (target.id !== coach.data?.caseId) await selectCase(target.id);
      const result = await businessIpc.analyses.run({
        caseId: target.id,
        requestId: id,
        resumeId: selectedResume,
        jdId: selectedJd,
        providerId: selectedProvider,
      });
      setAnalysis(result);
      const reports = await businessIpc.reports.list();
      setReportId(reports.find((report) => report.sourceId === result.id)?.id ?? null);
      await load();
    } catch (caught) {
      setAnalysisError(errorMessage(caught, t("business.analysisFailed")));
    } finally {
      setRunning(false);
      setRequestId(null);
    }
  };

  const cancelAnalysis = async () => {
    if (!requestId) return;
    await businessIpc.analyses.cancel(requestId).catch(() => {});
  };

  const startDrill = async (drill: DrillView) => {
    if (!analysis) return;
    setDrillBusy(drill.title);
    setDrillError(null);
    try {
      const task = await extendedIpc.training.create({
        title: `${t("business.drillTitlePrefix")}${drill.title}`.slice(0, 200),
        targetWeakness: drill.detail || drill.title,
        skillKey: "analysis-drill",
        questionKind: "drill",
        questionText:
          drill.question ||
          `${t("business.drillQuestionPrefix")}${drill.title}${t("business.drillQuestionSuffix")}${drill.detail ? `
${drill.detail}` : ""}`,
        caseId: analysis.caseId ?? null,
        difficulty: "medium",
        priority: "high",
      });
      navigate(`/training-center?task=${encodeURIComponent(task.id)}`);
    } catch (caught) {
      setDrillError(errorMessage(caught, t("business.drillFailed")));
    } finally {
      setDrillBusy(null);
    }
  };

  const openAnalysis = async (id: string) => {
    try {
      const result = await businessIpc.analyses.get(id);
      setAnalysis(result);
      const reports = await businessIpc.reports.list();
      setReportId(reports.find((report) => report.sourceId === result.id)?.id ?? null);
    } catch (caught) {
      setAnalysisError(errorMessage(caught, t("business.loadFailed")));
    }
  };

  const providerOptions = useMemo(
    () =>
      (aiSettings?.providers ?? []).map((provider) => ({
        value: provider.providerId,
        label: `${provider.providerId} · ${provider.model}`,
      })),
    [aiSettings],
  );

  const saveStatus: InlineStatusKind = saving ? "saving" : formError ? "failed" : "idle";

  return (
    <div className={"mjb-page" + (drag ? " mjb-role-drag" : "")}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (tab === "resumes" || tab === "jds") setDrag(true);
      }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag(false); }}
      onDrop={event => {
        event.preventDefault();
        setDrag(false);
        if (tab !== "resumes" && tab !== "jds") return;
        if (event.dataTransfer.files.length !== 1) {
          setFormError(t("desktop.dropOneDocumentAtA"));
          return;
        }
        void importFile(event.dataTransfer.files[0], tab === "jds" ? "jd" : "resume");
      }}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.markdown,.docx,.pdf"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }}
      />
      <PageHeader
        title={t("business.preparationTitle")}
        description={t("business.preparationDescription")}
      />
      {(tab === "resumes" || tab === "jds") && <p className="mjb-drop-label">
        {t("desktop.dropADocumentHereAnd")} TXT · Markdown · DOCX · PDF
      </p>}
      {coach.error && <p role="alert" className="mjb-note" data-tone="danger">{coach.error}</p>}
      {formError && !editor && (
        <p className="mjb-note" data-tone="danger" role="alert">{formError}</p>
      )}

      <SegmentedControl
        label={t("business.preparationTitle")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "resumes", label: t("business.tabResumes") },
          { value: "jds", label: t("business.tabJds") },
          { value: "cases", label: t("business.tabCases") },
          { value: "analysis", label: t("business.tabAnalysis") },
        ]}
      />

      {error && (
        <p className="mjb-note" data-tone="danger" role="alert">
          {error}{" "}
          <button type="button" className="mjb-ui-button" data-variant="link" data-size="sm" onClick={() => void load()}>
            {t("common.retry")}
          </button>
        </p>
      )}

      {loading ? (
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : (
        <>
          {tab === "resumes" && (
            <section className="mjb-section" aria-labelledby="resume-list-title">
              <h2 id="resume-list-title" className="mjb-section-title">{t("business.tabResumes")}</h2>
              <div className="mjb-business-toolbar">
                <Button variant="primary" onClick={() => openNew("resume")}>{t("business.newResume")}</Button>
                <Button variant="secondary" loading={importBusy} onClick={() => pickImport("resume")}>
                  {t("business.importFile")}
                </Button>
                <label className="mjb-business-muted">
                  <input
                    type="checkbox"
                    checked={includeDeleted}
                    onChange={(event) => setIncludeDeleted(event.target.checked)}
                  />{" "}
                  {t("business.includeDeleted")}
                </label>
              </div>
              {resumes.length === 0 ? (
                <EmptyState
                  title={t("business.emptyResumes")}
                  description={t("business.restoreHint")}
                />
              ) : (
                <DataTable caption={t("business.tabResumes")} rows={resumes} getRowKey={(resume) => resume.id}
                  columns={[
                    { key: "title", header: t("business.title"), render: (resume) => (
                        <>
                          <strong>{resume.title}</strong>
                          {resume.excerpt && <p className="mjb-business-muted">{resume.excerpt}</p>}
                        </>
                    ) },
                    { key: "status", header: t("insights.status"), render: (resume) =>
                      resume.deletedAt ? t("business.deleted") : resume.isDefault ? t("business.default") : "—" },
                    { key: "updated", header: t("table.updatedAt"), render: (resume) =>
                      <time dateTime={resume.updatedAt}>{new Date(resume.updatedAt).toLocaleDateString(locale)}</time> },
                    { key: "actions", header: t("table.actions"), render: (resume) => (
                        <div className="mjb-business-actions">
                          {resume.deletedAt ? (
                            <Button size="sm" onClick={() => void restoreItem("resume", resume.id)}>
                              {t("business.restore")}
                            </Button>
                          ) : (
                            <>
                              <Button size="sm" onClick={() => void openEdit("resume", resume.id)}>
                                {t("business.edit")}
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => void businessIpc.resumes.setDefault(resume.id).then(load)}
                                disabled={resume.isDefault}
                              >
                                {t("business.setDefault")}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setDeleteTarget({ kind: "resume", id: resume.id, title: resume.title })}
                              >
                                {t("business.delete")}
                              </Button>
                            </>
                          )}
                        </div>
                    ) },
                  ]}
                />
              )}
            </section>
          )}

          {tab === "jds" && (
            <section className="mjb-section" aria-labelledby="jd-list-title">
              <h2 id="jd-list-title" className="mjb-section-title">{t("business.tabJds")}</h2>
              <div className="mjb-business-toolbar">
                <Button variant="primary" onClick={() => openNew("jd")}>{t("business.newJd")}</Button>
                <Button variant="secondary" loading={importBusy} onClick={() => pickImport("jd")}>
                  {t("business.importFile")}
                </Button>
              </div>
              {importNotice && <p className="mjb-note" data-tone="warning">{importNotice}</p>}
              {jds.length === 0 ? (
                <EmptyState
                  title={t("business.emptyJds")}
                  description={t("business.restoreHint")}
                />
              ) : (
                <DataTable caption={t("business.tabJds")} rows={jds} getRowKey={(jd) => jd.id}
                  columns={[
                    { key: "title", header: t("business.position"), render: (jd) => (
                        <>
                          <strong>{jd.company} · {jd.position}</strong>
                          {jd.location && <span className="mjb-business-muted"> · {jd.location}</span>}
                          {jd.excerpt && <p className="mjb-business-muted">{jd.excerpt}</p>}
                        </>
                    ) },
                    { key: "status", header: t("insights.status"), render: (jd) =>
                      jd.deletedAt ? t("business.deleted") : "—" },
                    { key: "updated", header: t("table.updatedAt"), render: (jd) =>
                      <time dateTime={jd.updatedAt}>{new Date(jd.updatedAt).toLocaleDateString(locale)}</time> },
                    { key: "actions", header: t("table.actions"), render: (jd) => (
                        <div className="mjb-business-actions">
                          {jd.deletedAt ? (
                            <Button size="sm" onClick={() => void restoreItem("jd", jd.id)}>
                              {t("business.restore")}
                            </Button>
                          ) : (
                            <>
                              <Button size="sm" onClick={() => void openEdit("jd", jd.id)}>
                                {t("business.edit")}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setDeleteTarget({ kind: "jd", id: jd.id, title: `${jd.company} · ${jd.position}` })}
                              >
                                {t("business.delete")}
                              </Button>
                            </>
                          )}
                        </div>
                    ) },
                  ]}
                />
              )}
            </section>
          )}

          {tab === "cases" && (
            <section className="mjb-section" aria-labelledby="case-list-title">
              <h2 id="case-list-title" className="mjb-section-title">{t("business.tabCases")}</h2>
              <div className="mjb-business-toolbar">
                <Button variant="primary" onClick={() => { setCaseFormError(null); setCaseEditor(emptyCase()); }}>
                  {t("business.newCase")}
                </Button>
              </div>
              {cases.length === 0 ? (
                <EmptyState
                  title={t("business.emptyCases")}
                  description={t("business.caseEmptyHint")}
                  action={
                    <Button variant="primary" onClick={() => setCaseEditor(emptyCase())}>
                      {t("business.newCase")}
                    </Button>
                  }
                />
              ) : (
                <List
                  label={t("business.tabCases")}
                  items={cases.map((item) => ({
                    id: item.id,
                    content: (
                      <div className="mjb-business-row">
                        <div className="mjb-business-main">
                          <strong>{item.company} · {item.role}</strong>
                          <span className="mjb-business-muted"> · {statusLabel(t, item.status)} · {caseStageLabel(t, item.currentStage)}</span>
                          {item.deletedAt && (
                            <span className="mjb-business-muted"> · {t("business.deleted")}</span>
                          )}
                          <p className="mjb-business-muted">
                            {t("business.caseUpdated")}: {item.updatedAt}
                          </p>
                        </div>
                        <div className="mjb-business-actions">
                          {item.deletedAt ? (
                            <Button size="sm" onClick={() => void restoreItem("case", item.id)}>
                              {t("business.restore")}
                            </Button>
                          ) : (
                            <>
                              <Button size="sm" disabled={coach.busy || coach.data?.caseId === item.id}
                                onClick={() => void coach.act({type: "select"}, item.id)}>
                                {coach.data?.caseId === item.id ? (t("desktop.current")) : (t("desktop.setCurrent"))}
                              </Button>
                              <Button
                                size="sm"
                                onClick={() => {
                                  setCaseFormError(null);
                                  setCaseEditor({
                                    id: item.id,
                                    company: item.company,
                                    role: item.role,
                                    status: item.status,
                                    currentStage: item.currentStage,
                                    resumeId: item.resumeId ?? "",
                                    jdId: item.jdId ?? "",
                                    updatedAt: item.updatedAt,
                                  });
                                }}
                              >
                                {t("business.edit")}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setDeleteTarget({
                                  kind: "case",
                                  id: item.id,
                                  title: `${item.company} · ${item.role}`,
                                })}
                              >
                                {t("business.delete")}
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    ),
                  }))}
                />
              )}
            </section>
          )}

          {tab === "analysis" && (
            <section className="mjb-section" aria-labelledby="analysis-title">
              <h2 id="analysis-title" className="mjb-section-title">{t("business.tabAnalysis")}</h2>
              {providerOptions.length === 0 ? (
                <ModelSetupNotice />
              ) : (
                <div className="mjb-business-form">
                  <Field label={t("business.selectResume")}>
                    <Select
                      value={selectedResume}
                      onChange={(event) => setSelectedResume(event.target.value)}
                      options={resumes.filter((resume) => !resume.deletedAt).map((resume) => ({ value: resume.id, label: resume.title }))}
                    />
                  </Field>
                  <Field label={t("business.selectJd")}>
                    <Select
                      value={selectedJd}
                      onChange={(event) => setSelectedJd(event.target.value)}
                      options={jds.filter((jd) => !jd.deletedAt).map((jd) => ({ value: jd.id, label: `${jd.company} · ${jd.position}` }))}
                    />
                  </Field>
                  <Field label={t("business.selectProvider")}>
                    <Select
                      value={selectedProvider}
                      onChange={(event) => setSelectedProvider(event.target.value)}
                      options={providerOptions}
                    />
                  </Field>
                  <div className="mjb-business-toolbar">
                    <p className="mjb-coach-hint">{t("desktop.analysisUsesTheMatchingRole")}</p>
                    <Button variant="primary" loading={running} onClick={() => void runAnalysis()} disabled={!selectedResume || !selectedJd}>
                      {running ? t("business.running") : t("business.runAnalysis")}
                    </Button>
                    {running && (
                      <Button variant="secondary" onClick={() => void cancelAnalysis()}>
                        {t("business.cancelAnalysis")}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {analysisError && (
                <p className="mjb-note" data-tone="danger" role="alert">{analysisError}</p>
              )}

              {analysis && (
                <div className="mjb-business-result" aria-live="polite">
                  <h3 className="mjb-section-title">{t("business.analysisDone")}</h3>
                  <Button onClick={() => navigate("/mock-interview")}>{t("desktop.practiceThisRole")}</Button>
                  {coach.data && coach.data.caseId === analysis.caseId && <EvidenceLinks view={coach.data} />}
                  <p className="mjb-business-score">{analysis.overallScore} <span className="mjb-business-muted">/ 100</span></p>
                  <p className="mjb-business-muted">
                    {t("business.model")}：{analysis.modelProviderId} / {analysis.modelName} ·{" "}
                    {t("business.promptVersion")}：{analysis.promptVersion} · {t("business.rubric")}：{analysis.rubricKey} v{analysis.rubricVersion}
                  </p>
                  <table className="mjb-ui-table">
                    <caption className="mjb-ui-visually-hidden">{t("business.dimensions")}</caption>
                    <thead>
                      <tr><th scope="col">{t("business.dimensions")}</th><th scope="col">{t("business.overallScore")}</th></tr>
                    </thead>
                    <tbody>
                      {analysis.dimensions.map((dimension) => (
                        <tr key={dimension.dimension}>
                          <td>{dimension.dimension}</td>
                          <td>{dimension.score}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {perQuestionItems(analysis.perQuestion).length > 0 && (
                    <div>
                      <h3 className="mjb-section-title">{t("business.perQuestionTitle")}</h3>
                      <ol className="mjb-ui-list">
                        {perQuestionItems(analysis.perQuestion).map((item, index) => (
                          <li className="mjb-ui-list-item" key={`${index}-${item.question}`}>
                            <div>
                              <strong>{index + 1}. {item.question}</strong>
                              {item.assessment && <p>{item.assessment}</p>}
                              {item.suggestion && (
                                <p className="mjb-business-muted">{item.suggestion}</p>
                              )}
                            </div>
                            {item.score != null && (
                              <span className="mjb-business-muted">{item.score} / 100</span>
                            )}
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {drillItems(analysis.drillPlan).length > 0 && (
                    <div>
                      <h3 className="mjb-section-title">{t("business.drillTitle")}</h3>
                      <p className="mjb-business-muted">{t("business.drillDescription")}</p>
                      <ul className="mjb-ui-list">
                        {drillItems(analysis.drillPlan).map((drill, index) => (
                          <li className="mjb-ui-list-item" key={`${index}-${drill.title}`}>
                            <div>
                              <strong>{drill.title}</strong>
                              {drill.detail && <p className="mjb-business-muted">{drill.detail}</p>}
                            </div>
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={drillBusy === drill.title}
                              disabled={drillBusy !== null}
                              onClick={() => void startDrill(drill)}
                            >
                              {t("business.drillStart")}
                            </Button>
                          </li>
                        ))}
                      </ul>
                      {drillError && (
                        <p className="mjb-note" data-tone="danger" role="alert">{drillError}</p>
                      )}
                    </div>
                  )}
                  <div>
                    <h3 className="mjb-section-title">{t("business.summary")}</h3>
                    <p>{analysis.summary}</p>
                  </div>
                  <div>
                    <h3 className="mjb-section-title">{t("business.strengths")}</h3>
                    <ul>{analysis.strengths.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                  <div>
                    <h3 className="mjb-section-title">{t("business.weaknesses")}</h3>
                    <ul>{analysis.weaknesses.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                  <div>
                    <h3 className="mjb-section-title">{t("business.suggestions")}</h3>
                    <ul>{analysis.suggestions.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                  <div>
                    <h3 className="mjb-section-title">{t("business.nextAction")}</h3>
                    <p>{analysis.nextBestAction}</p>
                  </div>
                  <div className="mjb-business-toolbar">
                    {reportId && <Link className="mjb-ui-button" data-variant="secondary" to={`/report/${reportId}`}>{t("business.reportLink")}</Link>}
                    <Link className="mjb-ui-button" data-variant="secondary" to={`/analysis/${analysis.id}`}>{t("business.tabAnalysis")}</Link>
                  </div>
                </div>
              )}

              <h3 className="mjb-section-title">{t("business.emptyAnalyses")}</h3>
              {analyses.length === 0 ? (
                <p className="mjb-business-muted">{t("business.emptyAnalyses")}</p>
              ) : (
                <List
                  label={t("business.emptyAnalyses")}
                  items={analyses.map((item) => ({
                    id: item.id,
                    content: (
                      <div className="mjb-business-row">
                        <div className="mjb-business-main">
                          <strong>{item.summary}</strong>
                          <p className="mjb-business-muted">{item.scoreSource} · {item.createdAt}</p>
                        </div>
                        <div className="mjb-business-actions">
                          <span className="mjb-business-score">{item.overallScore}</span>
                          <Button size="sm" onClick={() => void openAnalysis(item.id)}>{t("business.edit")}</Button>
                        </div>
                      </div>
                    ),
                  }))}
                />
              )}
            </section>
          )}
        </>
      )}

      <Dialog
        open={Boolean(editor)}
        onClose={() => void closeEditor()}
        title={editor?.kind === "jd" ? t("business.newJd") : t("business.newResume")}
        footer={
          <>
            <Button variant="ghost" onClick={() => void closeEditor()}>{t("business.cancel")}</Button>
            <Button variant="primary" loading={saving} onClick={() => void saveEditor()}>{t("business.save")}</Button>
          </>
        }
      >
        {editor && (
          <div className="mjb-business-form">
            {draftNotice && <p className="mjb-note" role="status">{t("business.draftRestored")}</p>}
            {editor.kind === "resume" ? (
              <>
                <Field label={t("business.title")} error={formError ?? undefined}>
                  <Input value={editor.title} onChange={(event) => changeEditor({ ...editor, title: event.target.value })} />
                </Field>
                <Field label={t("business.content")}>
                  <textarea
                    className="mjb-ui-textarea"
                    rows={10}
                    value={editor.content}
                    onChange={(event) => changeEditor({ ...editor, content: event.target.value })}
                  />
                </Field>
              </>
            ) : (
              <>
                <Field label={t("business.company")} error={formError ?? undefined}>
                  <Input value={editor.company} onChange={(event) => changeEditor({ ...editor, company: event.target.value })} />
                </Field>
                <Field label={t("business.position")}>
                  <Input value={editor.position} onChange={(event) => changeEditor({ ...editor, position: event.target.value })} />
                </Field>
                <Field label={t("business.location")}>
                  <Input value={editor.location} onChange={(event) => changeEditor({ ...editor, location: event.target.value })} />
                </Field>
                <Field label={t("business.category")}>
                  <Input value={editor.category} onChange={(event) => changeEditor({ ...editor, category: event.target.value })} />
                </Field>
                <Field label={t("business.content")}>
                  <textarea
                    className="mjb-ui-textarea"
                    rows={10}
                    value={editor.content}
                    onChange={(event) => changeEditor({ ...editor, content: event.target.value })}
                  />
                </Field>
              </>
            )}
            <InlineStatus status={saveStatus} />
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(caseEditor)}
        onClose={() => setCaseEditor(null)}
        title={caseEditor?.id ? t("business.editCase") : t("business.newCase")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCaseEditor(null)}>{t("business.cancel")}</Button>
            <Button variant="primary" loading={caseSaving} onClick={() => void saveCase()}>
              {t("business.save")}
            </Button>
          </>
        }
      >
        {caseEditor && (
          <div className="mjb-business-form">
            <Field label={t("business.company")} error={caseFormError ?? undefined}>
              <Input
                value={caseEditor.company}
                onChange={(event) => setCaseEditor({ ...caseEditor, company: event.target.value })}
              />
            </Field>
            <Field label={t("business.position")}>
              <Input
                value={caseEditor.role}
                onChange={(event) => setCaseEditor({ ...caseEditor, role: event.target.value })}
              />
            </Field>
            <Field label={t("business.caseStatus")}>
              <Select
                value={caseEditor.status}
                onChange={(event) => setCaseEditor({ ...caseEditor, status: event.target.value })}
                options={[
                  { value: "active", label: t("business.caseStatusActive") },
                  { value: "paused", label: t("business.caseStatusPaused") },
                  { value: "completed", label: t("business.caseStatusCompleted") },
                  { value: "archived", label: t("business.caseStatusArchived") },
                ]}
              />
            </Field>
            <Field label={t("business.caseStage")}>
              <Select
                value={caseEditor.currentStage}
                onChange={(event) => setCaseEditor({ ...caseEditor, currentStage: event.target.value })}
                options={[
                  { value: "analysis", label: t("business.caseStageAnalysis") },
                  { value: "interview", label: t("business.caseStageInterview") },
                  { value: "training", label: t("business.caseStageTraining") },
                  { value: "completed", label: t("business.caseStageCompleted") },
                ]}
              />
            </Field>
            <Field label={t("business.caseResume")}>
              <Select
                value={caseEditor.resumeId}
                onChange={(event) => setCaseEditor({ ...caseEditor, resumeId: event.target.value })}
                options={[
                  { value: "", label: t("business.caseNone") },
                  ...resumes
                    .filter((resume) => !resume.deletedAt)
                    .map((resume) => ({ value: resume.id, label: resume.title })),
                ]}
              />
            </Field>
            <Field label={t("business.caseJd")}>
              <Select
                value={caseEditor.jdId}
                onChange={(event) => setCaseEditor({ ...caseEditor, jdId: event.target.value })}
                options={[
                  { value: "", label: t("business.caseNone") },
                  ...jds
                    .filter((jd) => !jd.deletedAt)
                    .map((jd) => ({ value: jd.id, label: `${jd.company} · ${jd.position}` })),
                ]}
              />
            </Field>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={t("business.delete")}
        description={deleteTarget?.title}
        tone="danger"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>{t("business.cancel")}</Button>
            <Button variant="danger" onClick={() => void removeItem()}>{t("business.delete")}</Button>
          </>
        }
      />
    </div>
  );
}
