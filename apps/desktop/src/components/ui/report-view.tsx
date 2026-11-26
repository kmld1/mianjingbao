import { useMemo, useState } from "react";
import type { ReportDocument } from "@/services/ipc";
import { useI18n } from "@/i18n";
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
export function ReportView({ report }: { report: ReportDocument }) {
  const { t } = useI18n();
  const [shareOpen, setShareOpen] = useState(false);
  const score = useMemo(() => scoreOf(report.markdown), [report.markdown]);
  const lines = useMemo(() => summaryLines(report.markdown), [report.markdown]);

  return (
    <article className="mjb-business-result" aria-label={report.title}>
      <p className="mjb-business-muted">
        {report.kind} · revision {report.revision}
        {report.externalModified ? t("business.reportExternalShort") : ""}
      </p>
      <div className="mjb-business-toolbar">
        <Button variant="secondary" size="sm" onClick={() => setShareOpen(true)}>
          {t("shareCard.open")}
        </Button>
      </div>
      <pre className="mjb-report-body">{report.markdown}</pre>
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