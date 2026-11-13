"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import { Search, Download, Pencil, Save, RefreshCw, ExternalLink, Trash2, Link2, MoreHorizontal, ChevronDown, Code2 } from "lucide-react";
import { Menu } from "@base-ui/react/menu";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useTranslations, useLocale } from "next-intl";
import { Link } from "@/i18n/navigation";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { ReportEntry, ReportDocument } from "@/lib/server/report-service";
import { registerDesktopDraftFlusher } from "@/lib/desktop-drafts-client";
import { WorkspaceEmpty } from "@/components/layout/workspace-heading";
import { formatTrainingLabel } from "@/lib/training-labels";
import styles from "./review-journal.module.css";

const REVIEW_FIELDS: Record<string, [string, string]> = {
  "岗位 / Role": ["目标岗位", "Target role"], "模式 / Mode": ["面试方式", "Interview mode"],
  "已存总分 / Saved overall score": ["本次总评", "Overall score"], "已存评分 / Saved score": ["本次评分", "Score"],
  "总结 / Summary": ["本次小结", "Review summary"], "优势 / Strengths": ["做得好的地方", "What worked"],
  "待改进 / Areas to practice": ["还可以练什么", "What to practice"], "建议 / Suggestions": ["练习建议", "Practice suggestions"],
  "下一步 / Next step": ["下次练什么", "Next practice"], "面试过程 / Interview rounds": ["面试过程", "Interview rounds"],
  "回答 / Answer": ["你的回答", "Your answer"], "反馈 / Feedback": ["反馈", "Feedback"],
  "训练目标 / Goal": ["练习重点", "Practice focus"], "题目 / Question": ["这次的问题", "The question"],
  "已存回答片段 / Saved answer excerpt": ["你的回答片段", "Your answer excerpt"], "评分来源 / Score source": ["评分来源", "Score source"],
  "标准 / Rubric": ["评分依据", "Scoring rubric"], "作答类型 / Attempt": ["练习方式", "Practice type"],
  "观察 / Observation": ["这次表现", "What this answer showed"], "记录类型 / Type": ["复盘类型", "Review type"],
  "已存分析 / Saved analysis": ["本次分析", "Analysis"],
};
const META_FIELDS = new Set(["记录类型 / Type", "模式 / Mode", "评分来源 / Score source", "作答类型 / Attempt", "标准 / Rubric", "训练目标 / Goal"]);

function parseDocumentLines(markdown: string, title: string, edited: boolean) {
  const generated = /^---\r?\nreport_id: /.test(markdown);
  let body = markdown.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "");
  if (generated && !edited) {
    body = body.trimStart().replace(/^# ([^\n]*)\n/, (whole, heading: string) =>
      heading.replace(/\\([\\`*_{}[\]#!<>|])/g, "$1") === title ? "" : whole);
    body = body.replace(/\n---\n本地事实记录 \/ Local record\.[^\n]*\n来源 \/ Source: [^\n]*\n?$/, "");
  }
  let fenced = false;
  let field = "";
  return body.split("\n").map((line) => {
    const marker = /^```/.test(line);
    if (marker) fenced = !fenced;
    if (!fenced && /^#{1,3} /.test(line)) field = line.replace(/^#{1,3} /, "");
    return { line, fenced, marker, field, generated };
  });
}

function MarkdownDocument({ markdown, title, edited }: { markdown: string; title: string; edited: boolean }) {
  const locale = useLocale();
  const t = useTranslations("history");
  const tCommon = useTranslations("common");
  const tGrowth = useTranslations("growth");
  const lines = useMemo(() => parseDocumentLines(markdown, title, edited), [markdown, title, edited]);
  const modeLabels: Record<string, string> = { technical: t("reviewModeTechnical"), hr: t("reviewModeHr"), pressure: t("reviewModePressure") };
  const sourceLabels: Record<string, string> = { ai_scored: tCommon("scoreSource.ai"), self_reported: tCommon("scoreSource.self"), manual: tCommon("scoreSource.manual") };
  const attemptLabels: Record<string, string> = { initial: tGrowth("attemptInitial"), original: tGrowth("attemptInitial"), revision: tGrowth("attemptRevision"), transfer: tGrowth("attemptTransfer") };
  return <div className={styles.narrative}>{lines.map(({ line, fenced, marker, field, generated }, index) => {
    if (marker || !line.trim()) return null;
    if (fenced) return <pre key={index}>{line}</pre>;
    let text = line.replace(/\\([\\`*_{}[\]#!<>|])/g, "$1");
    const heading = text.match(/^(#{1,3}) (.*)$/);
    if (heading) {
      const label = REVIEW_FIELDS[heading[2]]?.[locale.startsWith("en") ? 1 : 0] ?? heading[2];
      return heading[1].length < 3 ? <h4 key={index}>{label}</h4> : <h5 key={index}>{label}</h5>;
    }
    if (generated && META_FIELDS.has(field)) {
      if (field === "记录类型 / Type" && text === "mock_interview") text = t("kindInterview");
      else if (field === "模式 / Mode") text = modeLabels[text] ?? text;
      else if (field === "评分来源 / Score source") text = sourceLabels[text] ?? text;
      else if (field === "作答类型 / Attempt") text = attemptLabels[text] ?? text;
      else if (field === "标准 / Rubric" || field === "训练目标 / Goal") {
        const [name, ...version] = text.split(" · ");
        text = [formatTrainingLabel(name, tCommon), ...version].join(" · ");
      }
    }
    if (/^---\s*$/.test(text)) return <hr key={index} />;
    if (/^[-*] /.test(text)) return <div key={index} className={styles.bullet}><span aria-hidden="true">•</span><p>{text.slice(2)}</p></div>;
    if (/^> ?/.test(text)) return <blockquote key={index}>{text.replace(/^> ?/, "")}</blockquote>;
    return <p key={index}>{text}</p>;
  })}</div>;
}
async function reportRequest(method: string, payload: Record<string, unknown>) {
  const response = await fetch("/api/reports", {
    method,
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = await response.json().catch(() => null);
  return { response, json };
}

interface ReportEditState {
  document: ReportDocument | null;
  draft: string;
  editing: boolean;
  renaming: boolean;
  renameValue: string;
}

/** 关闭/切页保存期间仍可能输入：每次用最新版本串行排空正文和标题。 */
export async function flushReportEdits(
  state: { current: ReportEditState },
  write: (method: "PUT" | "PATCH", payload: Record<string, unknown>) => Promise<ReportDocument>,
  onSaved: (next: ReportEditState) => void,
) {
  for (;;) {
    const snapshot = { ...state.current };
    const report = snapshot.document;
    if (!report) return;
    const bodyChanged = snapshot.editing && snapshot.draft !== report.markdown;
    const title = snapshot.renameValue.trim();
    if (!bodyChanged && snapshot.renaming && !title) throw new Error("document_title_required");
    const titleChanged = snapshot.renaming && title !== report.title;
    if (!bodyChanged && !titleChanged) return;
    const saved = bodyChanged
      ? await write("PUT", { id: report.id, markdown: snapshot.draft, revision: report.revision })
      : await write("PATCH", { id: report.id, action: "rename", title, revision: report.revision });
    const live = state.current;
    if (live.document?.id !== report.id) continue;
    const next = {
      ...live, document: saved,
      draft: live.draft === snapshot.draft ? saved.markdown : live.draft,
      renaming: !bodyChanged && live.renameValue === snapshot.renameValue ? false : live.renaming,
    };
    state.current = next;
    onSaved(next);
  }
}

export function ReportLibrary({ initialReportId }: { initialReportId?: string }) {
  const t = useTranslations("history");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const [reports, setReports] = useState<ReportEntry[]>([]);
  const [deletedReports, setDeletedReports] = useState<ReportEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [nextDeletedCursor, setNextDeletedCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [deletedTotal, setDeletedTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingDeleted, setLoadingDeleted] = useState(false);
  const [libraryReady, setLibraryReady] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState(false);
  const [repairRun, setRepairRun] = useState(0);
  const [document, setDocument] = useState<ReportDocument | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRegenerateId, setConfirmRegenerateId] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [kind, setKind] = useState<"all" | ReportEntry["kind"]>("all");
  const [actionBusy, setActionBusy] = useState(false);
  const requestVersion = useRef(0);
  const expandedReport = useRef<string | null>(null);
  const listVersion = useRef(0);
  const openRequest = useRef<AbortController | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const moreRequest = useRef<AbortController | null>(null);
  const deletedRequest = useRef<AbortController | null>(null);
  const routedId = useRef<string | null>(null);
  const dirty = editing && draft !== document?.markdown;
  const editState = useRef<ReportEditState>({ document: null, draft: "", editing: false, renaming: false, renameValue: "" });
  const editFlush = useRef<Promise<void> | null>(null);
  useLayoutEffect(() => { editState.current = { document, draft, editing, renaming, renameValue }; }, [document, draft, editing, renaming, renameValue]);
  const flushCurrentEdits = useCallback(() => {
    if (editFlush.current) return editFlush.current;
    const operation = flushReportEdits(editState, async (method, payload) => {
      const { response, json } = await reportRequest(method, payload);
      if (!response.ok || !json?.success) throw new Error(response.status === 409 ? "document_conflict" : "document_not_saved");
      return json.data as ReportDocument;
    }, (next) => {
      setDocument(next.document);
      setDraft(next.draft);
      setRenaming(next.renaming);
      setReports((items) => items.map((item) => item.id === next.document?.id ? { ...item, ...next.document } : item));
    }).finally(() => { if (editFlush.current === operation) editFlush.current = null; });
    editFlush.current = operation;
    return operation;
  }, []);
  const active = useMemo(() => reports.filter((item) => !item.deleted), [reports]);
  const deleted = deletedReports;

  const open = useCallback(async (id: string) => {
    const version = ++requestVersion.current;
    openRequest.current?.abort();
    const controller = new AbortController();
    openRequest.current = controller;
    expandedReport.current = id;
    setExpandedId(id);
    setOpening(true);
    try {
      const response = await fetch(`/api/reports?id=${encodeURIComponent(id)}`, { cache: "no-store", credentials: "include", signal: controller.signal });
      if (response.status === 404) {
        if (version === requestVersion.current) toast.error(t("reviewUnavailable"));
        return;
      }
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error("report_load_failed");
      if (version !== requestVersion.current) return;
      setDocument(json.data);
      setReports((items) => items.some((item) => item.id === json.data.id)
        ? items.map((item) => item.id === json.data.id ? { ...item, ...json.data } : item)
        : [json.data as ReportEntry, ...items]);
      setDraft(json.data.markdown);
      setEditing(false);
      setSource(false);
      setRenaming(false);
      setConfirmDelete(false);
      setConfirmRegenerateId(null);
      setLoadError(false);
    } catch { if (!controller.signal.aborted && version === requestVersion.current) { setLoadError(true); toast.error(t("documentLoadFailed")); } }
    finally { if (version === requestVersion.current) setOpening(false); }
  }, [t]);

  const listQuery = useMemo(() => new URLSearchParams({ limit: "100", kind, search }).toString(), [kind, search]);
  const refresh = useCallback(async (quiet = false) => {
    const version = ++listVersion.current;
    listRequest.current?.abort();
    moreRequest.current?.abort();
    deletedRequest.current?.abort();
    moreRequest.current = null;
    deletedRequest.current = null;
    setLoadingMore(false);
    setLoadingDeleted(false);
    const controller = new AbortController();
    listRequest.current = controller;
    if (!quiet) { setLoading(true); setReports([]); setTotal(0); setNextCursor(null); }
    try {
      const response = await fetch(`/api/reports?${listQuery}`, { cache: "no-store", credentials: "include", signal: controller.signal });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error("report_load_failed");
      if (version !== listVersion.current || controller.signal.aborted) return [];
      const entries = json.data.reports as ReportEntry[];
      setReports(entries);
      setDeletedReports((json.data.deleted as ReportEntry[] | undefined) ?? []);
      setNextCursor((json.data.nextCursor as string | null | undefined) ?? null);
      setNextDeletedCursor((json.data.nextDeletedCursor as string | null | undefined) ?? null);
      setTotal(json.data.total ?? entries.length);
      setDeletedTotal(json.data.deletedTotal ?? json.data.deleted?.length ?? 0);
      setLibraryReady(true);
      setLoadError(false);
      return entries;
    } catch { if (!controller.signal.aborted && version === listVersion.current) { setLoadError(true); toast.error(t("documentLoadFailed")); } return []; }
    finally { if (version === listVersion.current) setLoading(false); }
  }, [listQuery, t]);
  const currentRefresh = useRef(refresh);
  useEffect(() => { currentRefresh.current = refresh; }, [refresh]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loading || moreRequest.current) return;
    const version = listVersion.current;
    const controller = new AbortController();
    moreRequest.current = controller;
    setLoadingMore(true);
    try {
      const response = await fetch(`/api/reports?${listQuery}&cursor=${encodeURIComponent(nextCursor)}`, { cache: "no-store", credentials: "include", signal: controller.signal });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error("report_load_failed");
      if (version !== listVersion.current || controller.signal.aborted) return;
      const page = (json.data.reports ?? []) as ReportEntry[];
      setReports((items) => {
        const seen = new Set(items.map((item) => item.id));
        return [...items, ...page.filter((item) => !seen.has(item.id))];
      });
      setNextCursor((json.data.nextCursor as string | null | undefined) ?? null);
      setTotal(json.data.total ?? 0);
    } catch { if (!controller.signal.aborted && version === listVersion.current) toast.error(t("documentLoadFailed")); }
    finally { if (moreRequest.current === controller) { moreRequest.current = null; setLoadingMore(false); } }
  }, [nextCursor, loading, listQuery, t]);

  const loadMoreDeleted = useCallback(async () => {
    if (!nextDeletedCursor || loading || deletedRequest.current) return;
    const version = listVersion.current;
    const controller = new AbortController();
    deletedRequest.current = controller;
    setLoadingDeleted(true);
    try {
      const response = await fetch(`/api/reports?deletedOnly=1&deletedCursor=${encodeURIComponent(nextDeletedCursor)}`, { cache: "no-store", credentials: "include", signal: controller.signal });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error("report_load_failed");
      if (version !== listVersion.current || controller.signal.aborted) return;
      setDeletedReports((items) => {
        const seen = new Set(items.map((item) => item.id));
        return [...items, ...(json.data.deleted as ReportEntry[]).filter((item) => !seen.has(item.id))];
      });
      setNextDeletedCursor(json.data.nextDeletedCursor ?? null);
      setDeletedTotal(json.data.deletedTotal ?? 0);
    } catch { if (!controller.signal.aborted && version === listVersion.current) toast.error(t("documentLoadFailed")); }
    finally { if (deletedRequest.current === controller) { deletedRequest.current = null; setLoadingDeleted(false); } }
  }, [nextDeletedCursor, loading, t]);

  const cancelListRequests = useCallback(() => {
    listVersion.current++;
    listRequest.current?.abort(); moreRequest.current?.abort(); deletedRequest.current?.abort();
  }, []);
  const cancelOpenRequest = useCallback(() => { requestVersion.current++; openRequest.current?.abort(); }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) void refresh(); });
    return () => { cancelled = true; cancelListRequests(); };
  }, [refresh, cancelListRequests]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setDesktop(Boolean(getDesktopBridge()));
      if (initialReportId) void open(initialReportId);
    });
    return () => { cancelled = true; cancelOpenRequest(); };
  }, [open, initialReportId, cancelOpenRequest]);

  useEffect(() => {
    if (!libraryReady) return;
    const controller = new AbortController();
    const waitUntilVisible = () => window.document.visibilityState !== "hidden" ? Promise.resolve() : new Promise<void>((resolve) => {
      const resume = () => { if (window.document.visibilityState === "hidden" && !controller.signal.aborted) return; window.document.removeEventListener("visibilitychange", resume); controller.signal.removeEventListener("abort", resume); resolve(); };
      window.document.addEventListener("visibilitychange", resume);
      controller.signal.addEventListener("abort", resume, { once: true });
    });
    void (async () => {
      setRepairing(true);
      setRepairError(false);
      let restart = true;
      let repaired = false;
      try {
        for (;;) {
          await waitUntilVisible();
          if (controller.signal.aborted) return;
          const response = await fetch("/api/reports", { method: "POST", credentials: "include", signal: controller.signal,
            headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "backfill", restart }),
          });
          const json = await response.json();
          if (!response.ok || !json.success) throw new Error("report_repair_failed");
          repaired ||= json.data.created > 0;
          if (!json.data.more) break;
          restart = false;
        }
        if (repaired && !controller.signal.aborted) {
          await currentRefresh.current(true);
          if (!controller.signal.aborted && initialReportId && expandedReport.current === initialReportId && editState.current.document?.id !== initialReportId) void open(initialReportId);
        }
      } catch { if (!controller.signal.aborted) setRepairError(true); }
      finally { if (!controller.signal.aborted) setRepairing(false); }
    })();
    return () => controller.abort();
  }, [libraryReady, repairRun, initialReportId, open]);

  useEffect(() => {
    if (loading || !initialReportId || document?.id !== initialReportId || expandedId !== initialReportId || routedId.current === initialReportId) return;
    const frame = requestAnimationFrame(() => {
      const row = window.document.getElementById(`review-${initialReportId}`);
      if (!row) return;
      row?.scrollIntoView({ block: "start" });
      row?.focus({ preventScroll: true });
      routedId.current = initialReportId;
    });
    return () => cancelAnimationFrame(frame);
  }, [initialReportId, document, expandedId, loading]);

  useEffect(() => {
    if (!dirty && !renaming) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const preventNavigation = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("a[href]")) {
        event.preventDefault(); event.stopPropagation(); toast.error(t("documentUnsaved"));
      }
    };
    if (!getDesktopBridge()) window.addEventListener("beforeunload", warn);
    window.document.addEventListener("click", preventNavigation, true);
    return () => { window.removeEventListener("beforeunload", warn); window.document.removeEventListener("click", preventNavigation, true); };
  }, [dirty, renaming, t]);

  useEffect(() => registerDesktopDraftFlusher(flushCurrentEdits), [flushCurrentEdits]);

  const save = async () => {
    if (!document || saving || actionBusy || opening) return;
    setSaving(true);
    try {
      await flushCurrentEdits();
      setEditing(false);
      void refresh();
      toast.success(t("documentSaved"));
    } catch (error) { toast.error(t(error instanceof Error && error.message === "document_conflict" ? "documentConflict" : "documentSaveFailed")); }
    finally { setSaving(false); }
  };

  const rename = async () => {
    if (!document || renaming === false || actionBusy || saving || opening) return;
    const title = renameValue.trim();
    if (!title) { toast.error(t("documentTitleRequired")); return; }
    setActionBusy(true);
    try {
      await flushCurrentEdits();
      setRenaming(false);
      setSearch("");
      void refresh();
      toast.success(t("documentRenamed"));
    } catch (error) { toast.error(t(error instanceof Error && error.message === "document_conflict" ? "documentConflict" : "documentRenameFailed")); }
    finally { setActionBusy(false); }
  };

  const remove = async () => {
    if (!document || actionBusy || saving || opening || regenerating || editing || renaming) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setActionBusy(true);
    try {
      const { response } = await reportRequest("PATCH", { id: document.id, action: "delete", revision: document.revision });
      if (response.status === 409) { toast.error(t("documentConflict")); return; }
      if (!response.ok) throw new Error("delete_failed");
      setReports((items) => items.map((item) => item.id === document.id ? { ...item, deleted: true } : item));
      setDocument(null);
      setDraft("");
      setConfirmDelete(false);
      setExpandedId(null);
      expandedReport.current = null;
      await refresh();
      toast.success(t("documentDeleted"));
    } catch { toast.error(t("documentDeleteFailed")); }
    finally { setActionBusy(false); }
  };

  const regenerate = async (id: string) => {
    if (regenerating || editing || renaming || actionBusy || saving || opening) return;
    if (confirmRegenerateId !== id) { setConfirmRegenerateId(id); return; }
    setRegenerating(true);
    setConfirmDelete(false);
    try {
      const { response, json } = await reportRequest("PATCH", { id, action: "regenerate" });
      if (!response.ok || !json?.success) throw new Error("regenerate_failed");
      setConfirmRegenerateId(null);
      await refresh();
      setKind("all");
      setSearch("");
      await open(id);
      toast.success(t("documentRegenerated"));
    } catch { toast.error(t("documentRegenerateFailed")); }
    finally { setRegenerating(false); }
  };

  const download = () => {
    if (!document) return;
    const url = URL.createObjectURL(new Blob([document.markdown], { type: "text/markdown;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url; link.download = document.fileName; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const blocked = editing || renaming || saving || actionBusy || regenerating;
  // 单条深链可以位于分页窗口之外，刷新首屏也应保留展开的位置。
  const pinned = document && expandedId === document.id && !active.some((item) => item.id === document.id) &&
    (kind === "all" || document.kind === kind) && `${document.title} ${document.fileName}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) ? document : null;
  const visible = pinned ? [...active, pinned] : active;
  const filtered = kind !== "all" || Boolean(search.trim());
  const kindLabel = (value: ReportEntry["kind"]) => t(value === "interview" ? "kindInterview" : value === "training" ? "kindTraining" : "kindHistory");
  const days = new Map<string, ReportEntry[]>();
  for (const report of [...visible].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))) {
    const date = new Date(report.createdAt);
    const key = Number.isNaN(date.getTime()) ? "unknown" : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    days.set(key, [...(days.get(key) ?? []), report]);
  }
  const toggleReview = (id: string) => {
    if (blocked) { toast.error(t("documentUnsaved")); return; }
    if (expandedId === id) {
      requestVersion.current++;
      openRequest.current?.abort();
      setExpandedId(null);
      expandedReport.current = null;
      setOpening(false);
      setConfirmDelete(false);
      return;
    }
    void open(id);
  };
  const renderDetail = (review: ReportDocument) => <div className={styles.reviewDetail}>
    <div className={styles.detailHeading}>
      <h4>{editing ? t("reviewEditTitle") : source ? t("reviewSourceTitle") : t("reviewDetailTitle")}</h4>
      <div className={styles.detailActions}>
        {editing ? <>
          <Button size="sm" disabled={saving} onClick={() => void save()}><Save size={14} />{t("saveDocument")}</Button>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setEditing(false); setDraft(review.markdown); }}>{t("cancelEdit")}</Button>
        </> : !renaming && <>
          <Link className="workspace-text-link" href={review.sourceRoute as Parameters<typeof Link>[0]["href"]} prefetch={false}><Link2 size={14} />{t("documentSource")}</Link>
          <Button size="sm" variant="outline" disabled={actionBusy || regenerating} onClick={() => { setEditing(true); setDraft(review.markdown); setConfirmDelete(false); }}><Pencil size={14} />{t("reviewEdit")}</Button>
          <Menu.Root>
            <Menu.Trigger className={styles.moreButton} disabled={actionBusy || regenerating} aria-label={t("reviewMore")}><MoreHorizontal size={18} /></Menu.Trigger>
            <Menu.Portal><Menu.Positioner sideOffset={6} align="end"><Menu.Popup className={styles.menu}>
              <Menu.Item className={styles.menuItem} onClick={() => { setRenaming(true); setRenameValue(review.title); setConfirmDelete(false); }}><Pencil size={14} />{t("documentRename")}</Menu.Item>
              <Menu.Item className={styles.menuItem} onClick={download}><Download size={14} />{t("exportMarkdown")}</Menu.Item>
              <Menu.Item className={styles.menuItem} onClick={() => { setSource(!source); setConfirmDelete(false); }}><Code2 size={14} />{source ? t("reviewBackToSummary") : t("reviewViewSource")}</Menu.Item>
              {desktop && <Menu.Item className={styles.menuItem} onClick={() => { void getDesktopBridge()?.openReport(review.id).catch(() => toast.error(t("documentLoadFailed"))); }}><ExternalLink size={14} />{t("openDocument")}</Menu.Item>}
              <Menu.Item className={`${styles.menuItem} ${styles.destructive}`} onClick={() => void remove()}><Trash2 size={14} />{t("documentDelete")}</Menu.Item>
            </Menu.Popup></Menu.Positioner></Menu.Portal>
          </Menu.Root>
        </>}
      </div>
    </div>
    {renaming && <div className={styles.renameForm}>
      <label htmlFor={`review-title-${review.id}`}>{t("documentTitle")}</label>
      <div><input id={`review-title-${review.id}`} autoFocus value={renameValue} disabled={actionBusy} onChange={(event) => { editState.current.renameValue = event.target.value; setRenameValue(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") void rename(); if (event.key === "Escape" && !actionBusy) setRenaming(false); }} /><Button size="sm" disabled={actionBusy} onClick={() => void rename()}>{t("documentRenameSave")}</Button><Button size="sm" variant="ghost" disabled={actionBusy} onClick={() => setRenaming(false)}>{t("cancel")}</Button></div>
    </div>}
    {confirmDelete && <div className={styles.deleteConfirmation} role="alert">
      <p>{t("documentDeleteConfirm")}</p><div><Button size="sm" variant="destructive" disabled={actionBusy || regenerating} onClick={() => void remove()}>{t("documentDeleteConfirmAction")}</Button><Button size="sm" variant="ghost" disabled={actionBusy} onClick={() => setConfirmDelete(false)}>{t("cancel")}</Button></div>
    </div>}
    {editing ? <div className={styles.editArea}>
      <p>{t("reviewEditHint")}</p><textarea aria-label={t("source")} disabled={saving} spellCheck={false} value={draft} onChange={(event) => { editState.current.draft = event.target.value; setDraft(event.target.value); }} />
    </div> : source ? <pre className={styles.source}>{review.markdown}</pre> : <MarkdownDocument markdown={review.markdown} title={review.title} edited={review.edited} />}
    {!editing && !renaming && review.relatedLinks.some((link) => link.href !== review.sourceRoute) && <div className={styles.related}>
      <span>{t("reviewContinue")}</span>{review.relatedLinks.filter((link) => link.href !== review.sourceRoute).map((link) => <Link key={link.href} href={link.href as Parameters<typeof Link>[0]["href"]} prefetch={false} className="workspace-text-link">{link.kind === "transfer" ? t("documentTransferLink") : link.kind === "revision" ? t("documentRevisionLink") : link.kind === "original" ? t("documentOriginalLink") : link.title}</Link>)}
    </div>}
  </div>;

  return <section className={styles.journal}>
    <div className={styles.controls}>
      <div className={styles.filter}>
        <select aria-label={t("reviewFilter")} value={kind} disabled={blocked} onChange={(event) => setKind(event.target.value as typeof kind)}>
          <option value="all">{t("reviewAll")}</option><option value="interview">{t("kindInterview")}</option><option value="training">{t("kindTraining")}</option><option value="history">{t("kindHistory")}</option>
        </select>
        <span>{t("reviewCount", { count: total })}</span>
      </div>
      <div className={styles.searchActions}>
        <div className={styles.search}><Search size={15} aria-hidden="true" /><input aria-label={t("searchDocuments")} placeholder={t("searchDocuments")} value={search} disabled={blocked} onChange={(event) => setSearch(event.target.value)} /></div>
        <Button size="icon-sm" variant="ghost" disabled={loading || blocked || opening} aria-label={t("refreshDocuments")} title={t("refreshDocuments")} onClick={() => { void refresh(); if (!repairing) setRepairRun((run) => run + 1); }}><RefreshCw size={15} className={loading ? "animate-spin" : undefined} /></Button>
      </div>
    </div>
    {repairing && <p className={styles.status} role="status">{t("restoringDocuments")}</p>}
    {repairError && <div className={styles.status} role="alert"><p>{t("restoreDocumentsFailed")}</p><Button size="sm" variant="outline" onClick={() => setRepairRun((run) => run + 1)}>{t("reviewRetry")}</Button></div>}
    {loading ? <p className={styles.status} role="status">{tCommon("loading")}</p> : loadError && active.length === 0 ? <div className={styles.status} role="alert"><p>{t("documentLoadFailed")}</p><Button size="sm" variant="outline" onClick={() => void refresh()}>{t("reviewRetry")}</Button></div> : visible.length === 0 ? <WorkspaceEmpty title={filtered ? t("reviewNoMatches") : t("reviewEmptyTitle")} description={filtered ? t("reviewNoMatchesHint") : t("noDocuments")} action={filtered ? <Button variant="outline" onClick={() => { setKind("all"); setSearch(""); }}>{t("reviewClearFilters")}</Button> : <Link href="/training-center" className="workspace-primary-link">{t("reviewStartPractice")}</Link>} /> : <div className={styles.days}>
      {[...days.entries()].map(([day, entries]) => {
        const date = new Date(entries[0].createdAt);
        const validDate = !Number.isNaN(date.getTime());
        return <section key={day} className={styles.day} aria-labelledby={`review-day-${day}`}>
          <header className={styles.dayHeading}><h2 id={`review-day-${day}`}>{validDate ? date.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" }) : t("reviewUnknownDate")}</h2>{validDate && <span>{date.toLocaleDateString(locale, { weekday: "short" })}</span>}</header>
          {entries.map((report) => {
            const selected = expandedId === report.id;
            const ready = selected && document?.id === report.id && !opening;
            return <article key={report.id} className={styles.entry}>
              <h3><button id={`review-${report.id}`} type="button" className={styles.entryButton} aria-label={t(selected ? "reviewCollapseTitle" : "reviewOpenTitle", { title: report.title })} aria-expanded={selected} aria-controls={`review-body-${report.id}`} disabled={blocked} onClick={() => toggleReview(report.id)}>
                <span className={styles.entryText}><span className={styles.entryTitle}>{report.title}</span><span className={styles.entryMeta}><span>{kindLabel(report.kind)}</span><time dateTime={report.createdAt}>{new Date(report.createdAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</time>{report.edited && <span>{t("documentEdited")}</span>}</span></span>
                <span className={styles.openLabel}>{selected ? t("reviewCollapse") : t("reviewOpen")}<ChevronDown size={16} aria-hidden="true" /></span>
              </button></h3>
              <div id={`review-body-${report.id}`} hidden={!selected}>
                {selected && (ready && document ? renderDetail(document) : opening ? <p className={styles.status} role="status">{tCommon("loading")}</p> : <div className={styles.status} role="alert"><p>{t("documentLoadFailed")}</p><Button size="sm" variant="outline" onClick={() => void open(report.id)}>{t("reviewRetry")}</Button></div>)}
              </div>
            </article>;
          })}
        </section>;
      })}
    </div>}
    {nextCursor && <div className={styles.loadMore}><Button size="sm" variant="outline" disabled={loading || loadingMore || blocked} onClick={() => void loadMore()}>{loadingMore ? tCommon("loading") : t("loadMoreDocuments")}</Button></div>}
    {deleted.length > 0 && <div className={styles.deleted}>
      <button type="button" className={styles.deletedToggle} onClick={() => setShowDeleted(!showDeleted)} aria-expanded={showDeleted} disabled={blocked || opening}>{t("deletedDocuments", { count: deletedTotal })}<ChevronDown size={14} /></button>
      {showDeleted && <div className={styles.deletedList}>
        {deleted.map((report) => <div key={report.id} className={styles.deletedEntry}><div><span>{report.title}</span><Button size="sm" variant="ghost" disabled={blocked || opening} onClick={() => void regenerate(report.id)}>{confirmRegenerateId === report.id ? t("documentRegenerateConfirm") : t("documentRegenerate")}</Button></div>{confirmRegenerateId === report.id && <p>{t("documentRegenerateHint")}<button type="button" disabled={regenerating} onClick={() => setConfirmRegenerateId(null)}>{t("cancel")}</button></p>}</div>)}
        {nextDeletedCursor && <Button size="sm" variant="outline" disabled={loading || loadingDeleted || blocked} onClick={() => void loadMoreDeleted()}>{loadingDeleted ? tCommon("loading") : t("loadMoreDocuments")}</Button>}
      </div>}
    </div>}
  </section>;
}
