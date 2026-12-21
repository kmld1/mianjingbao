import {ReportPractice} from "@/coach/practice";
import { useMemo, useState } from "react";
import {Link, useInRouterContext} from "react-router-dom";
import {desktopFiles, type ReportDocument} from "@/services/ipc";
import { localizedError, useI18n } from "@/i18n";
import { Button } from "./button";
import { ShareCardDialog } from "@/features/share/share-card-dialog";

function scoreOf(markdown: string): number | null {
  const match = markdown.match(/(?:正式总分|正式得分|Formal score|Overall score|Final score)[：:]\s*(\d{1,3})/);
  if (!match) return null;
  const score = Number(match[1]);
  return Number.isFinite(score) && score >= 0 && score <= 100 ? score : null;
}

function summaryLines(markdown: string): string[] {
  return markdown
    .split("\n")
    .map((line) => line.replace(/^[-#>*\s]+/, "").trim())
    .filter((line) => line && !/^[-|:\s]+$/.test(line))
    .slice(0, 5);
}

/**
 * 正式报告阅读视图：Markdown 以等宽换行展示，保留程序生成的结构。
 * 不在前端重新解释 Markdown，也不允许把未完成会话的内容当作报告。
 */
export function ReportView({ report, full = false }: { report: ReportDocument; full?: boolean }) {
  const router = useInRouterContext();
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = async (reveal: boolean) => {
    setBusy(true);
    setError("");
    setSuccess(false);
    try {
      if (reveal) await desktopFiles.reveal(report.id);
      else setSuccess(await desktopFiles.export(report.title,report.markdown));
    } catch (e) {setError(localizedError(e,t("business.saveFailed")));}
    finally {setBusy(false);}
  };
  const { t } = useI18n();
  const [selection, setSelection] = useState("");
  const capture = (element: HTMLElement) => {
    const range = window.getSelection();
    if (!range || range.isCollapsed || !element.contains(range.anchorNode) || !element.contains(range.focusNode)) return;
    const text = range.toString().trim();
    if (report.markdown.includes(text)) setSelection(text);
  };
  const [shareOpen, setShareOpen] = useState(false);
  const score = useMemo(() => scoreOf(report.markdown), [report.markdown]);
  const lines = useMemo(() => summaryLines(report.markdown), [report.markdown]);

  return (
    <article className="mjb-business-result" aria-label={report.title}>
      <p className="mjb-business-muted">
        {report.kind} · {t("desktop.reportVersion")} {report.revision}
        {report.externalModified ? t("business.reportExternalShort") : ""}
      </p>
      <div className="mjb-business-toolbar">
        {!full && router && <Link className="mjb-ui-button" data-variant="secondary" data-size="sm" to={"/report/" + encodeURIComponent(report.id)}>{t("desktop.editFullReport")}</Link>}
        <Button size="sm" disabled={busy} onClick={() => void file(false)}>{t("desktop.export")}</Button>
        <Button size="sm" disabled={busy} onClick={() => void file(true)}>{t("desktop.reportFolder")}</Button>
        <Button variant="secondary" size="sm" onClick={() => setShareOpen(true)}>
          {t("shareCard.open")}
        </Button>
      </div>
      {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
      {success && <p role="status">{t("desktop.exported")}</p>}
      <pre className="mjb-report-body" tabIndex={0} onMouseUp={event => capture(event.currentTarget)}
        onKeyUp={event => capture(event.currentTarget)}>{report.markdown}</pre>
      <div className="mjb-business-toolbar">
        <ReportPractice report={report} selection={selection} />
        <span className="mjb-coach-hint">{selection ? selection.slice(0, 36) + (selection.length > 36 ? "…" : "")
          : t("desktop.selectASentenceAboveOr")}</span>
      </div>
      <ShareCardDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        data={{
          title: report.title,
          score,
          lines,
          footer: t("shareCard.footer"),
          brand: t("shareCard.brand"),
          scoreLabel: t("shareCard.scoreLabel"),
        }}
      />
    </article>
  );
}