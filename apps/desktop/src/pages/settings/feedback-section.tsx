import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { List } from "@/components/ui/list";
import { localizedError, useI18n } from "@/i18n";
import { businessIpc, isTauri, type FeedbackRecord } from "@/services/ipc";

/** F37 本地反馈：只写本地 SQLite 与 event_log，不上传。 */
export function FeedbackSection() {
  const { t } = useI18n();
  const [records, setRecords] = useState<FeedbackRecord[]>([]);
  const [understood, setUnderstood] = useState(false);
  const [useful, setUseful] = useState(false);
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState<InlineStatusKind>("idle");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const pending = useRef<{ payload: string; id: string } | null>(null);

  const load = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setRecords(await businessIpc.feedback.list(10));
      setError(null);
    } catch (caught) {
      setError(localizedError(caught, t("business.loadFailed")));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    if (inFlight.current) return;
    const input = { understood, useful, comment: comment.trim(), sourcePage: "settings" };
    const payload = JSON.stringify(input);
    if (pending.current?.payload !== payload) {
      pending.current = { payload, id: crypto.randomUUID() };
    }
    inFlight.current = true;
    setStatus("saving");
    setError(null);
    try {
      await businessIpc.feedback.submit({ ...input, submissionId: pending.current.id });
      pending.current = null;
      setComment("");
      setUnderstood(false);
      setUseful(false);
      setStatus("saved");
      await load();
    } catch (caught) {
      setStatus("failed");
      setError(localizedError(caught, t("business.saveFailed")));
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <div className="mjb-business-form">
      <p className="mjb-note">{t("settings.feedbackDescription")}</p>
      <label>
        <input
          type="checkbox"
          checked={understood}
          onChange={(event) => setUnderstood(event.target.checked)}
        />{" "}
        {t("settings.feedbackUnderstood")}
      </label>
      <label>
        <input
          type="checkbox"
          checked={useful}
          onChange={(event) => setUseful(event.target.checked)}
        />{" "}
        {t("settings.feedbackUseful")}
      </label>
      <textarea
        className="mjb-ui-textarea"
        rows={4}
        aria-label={t("settings.feedbackComment")}
        placeholder={t("settings.feedbackComment")}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      <div className="mjb-business-toolbar">
        <Button variant="primary" loading={status === "saving"} onClick={() => void submit()}>
          {t("settings.feedbackSubmit")}
        </Button>
        <InlineStatus status={status} />
      </div>
      {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}

      <h3 className="mjb-section-title">{t("settings.feedbackRecent")}</h3>
      {records.length === 0 ? (
        <EmptyState title={t("settings.feedbackEmpty")} description={t("settings.feedbackEmptyHint")} />
      ) : (
        <List
          label={t("settings.feedbackRecent")}
          items={records.map((record) => ({
            id: record.id,
            content: (
              <div className="mjb-business-main">
                <strong>
                  {record.understood ? t("settings.feedbackUnderstoodShort") : "—"} ·{" "}
                  {record.useful ? t("settings.feedbackUsefulShort") : "—"}
                </strong>
                <p>{record.comment || t("settings.feedbackNoComment")}</p>
                <p className="mjb-business-muted">
                  {record.status} · {record.sourcePage} · {record.createdAt}
                </p>
              </div>
            ),
          }))}
        />
      )}
    </div>
  );
}
