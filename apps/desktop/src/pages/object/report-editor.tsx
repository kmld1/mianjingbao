import {useEffect, useRef, useState} from "react";
import {useNavigate} from "react-router-dom";
import {draftRegistry} from "@/app/draft-registry";
import {DraftWriteQueue} from "@/pages/role-preparation/draft-write-queue";
import {Button} from "@/components/ui/button";
import {Dialog} from "@/components/ui/dialog";
import {Field} from "@/components/ui/field";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {ReportView} from "@/components/ui/report-view";
import {businessIpc, desktopFiles, type ReportDocument} from "@/services/ipc";
import {localizedError, useI18n} from "@/i18n";
import {refreshCoach} from "@/coach/use-coach";

type Text = {title: string; markdown: string; revision: string};

export function ReportEditor({initial}: {initial: ReportDocument}) {
  const {t} = useI18n();
  const navigate = useNavigate();
  const [report, setReport] = useState(initial);
  const [text, setText] = useState<Text>();
  const [confirm, setConfirm] = useState<"delete" | "adopt">();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const queue = useRef<DraftWriteQueue<Text> | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const saving = useRef(false);
  const conflict = !!text && text.revision !== report.revision;

  useEffect(() => {
    const release = draftRegistry.register("report:" + report.id, async () => {
      if (saving.current) return {status: "blocked"};
      window.clearTimeout(timer.current);
      return {status: await queue.current?.flush() ? "saved" : "clean"};
    });
    return () => {release(); window.clearTimeout(timer.current);};
  }, [report.id]);

  async function run(action: () => Promise<void>) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {await action();}
    catch (e) {
      setError(localizedError(e,t("business.saveFailed")));
      setConfirm(undefined);
      if (typeof e === "object" && e && "code" in e && (e.code === "EXTERNAL_MODIFICATION" || e.code === "CONFLICT")) {
        try { setReport(await businessIpc.reports.get(report.id)); }
        catch (readError) { setError(localizedError(readError,t("business.loadFailed"))); }
      }
    } finally {saving.current = false; setBusy(false);}
  }

  const edit = () => run(async () => {
    const old = await businessIpc.drafts.get("report", report.id);
    const next: Text = {title: report.title, markdown: report.markdown, revision: report.revision};
    if (old) {
      for (const field of ["title","markdown","revision"] as const) {
        const value = old.content[field];
        if (typeof value === "string") next[field] = value;
      }
      setMessage(t("desktop.draftRestore"));
    }
    queue.current = new DraftWriteQueue(next,old?.version,async (value, version) =>
      (await businessIpc.drafts.save("report", report.id, value, version)).version);
    setText(next);
  });
  function change(next: Text) {
    if (saving.current) return;
    setText(next);
    queue.current?.update(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void queue.current?.flush().catch(e => setError(localizedError(e,t("business.saveFailed"))));
    },400);
  }
  const close = async (save: boolean) => {
    if (!text) return;
    window.clearTimeout(timer.current);
    await queue.current?.flush();
    const version = queue.current?.persistedVersion;
    if (save) {
      const updated = await businessIpc.reports.update({id: report.id, title: text.title, markdown: text.markdown,
        expectedRevision: text.revision, adoptExternal: false});
      setReport(updated);
      refreshCoach();
    }
    if (version !== undefined) await businessIpc.drafts.discard("report",report.id,version);
    queue.current = undefined;
    setText(undefined);
  };
  const apply = () => run(async () => {
    if (confirm === "delete") {
      await businessIpc.reports.remove(report.id, report.revision);
      refreshCoach();
      saving.current = false;
      navigate("/history?reports=1",{replace:true});
    } else if (confirm === "adopt") {
      setReport(await businessIpc.reports.update({id:report.id,expectedRevision:report.revision,adoptExternal:true}));
      refreshCoach();
    }
    setConfirm(undefined);
  });

  return <section className="mjb-section mjb-coach-stack">
    <h2 className="mjb-section-title">{report.title}</h2>
    {error && <p role="alert" className="mjb-note" data-tone="danger">{error}</p>}
    {message && <p role="status" className="mjb-note">{message}</p>}
    {report.externalModified && <p className="mjb-note" data-tone="warning">{t("business.externalModified")}</p>}
    {conflict && <p className="mjb-note" data-tone="warning">{t("desktop.draftConflict")}</p>}
    <div className="mjb-business-toolbar">
      {text ? <>
        <Button variant="primary" disabled={busy || conflict || report.externalModified || !text.markdown.trim() || !text.title.trim()}
          onClick={() => void run(() => close(true))}>{t("business.save")}</Button>
        <Button disabled={busy} onClick={() => void run(() => close(false))}>{t("common.cancel")}</Button>
        <Button disabled={busy} onClick={() => void run(async () => {
          if (await desktopFiles.export(text.title, text.markdown)) setMessage(t("desktop.exported"));
        })}>{t("desktop.exportDraft")}</Button>
      </> : <>
        <Button disabled={busy} onClick={() => void edit()}>{t("desktop.reportEditor")}</Button>
        {report.externalModified && <Button disabled={busy} onClick={() => setConfirm("adopt")}>{t("desktop.adopt")}</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => setConfirm("delete")}>{t("business.delete")}</Button>
      </>}
    </div>
    {text ? <>
      <Field label={t("business.title")}>
        <Input value={text.title} disabled={busy} onChange={event => change({...text,title:event.target.value})} />
      </Field>
      <Field label={t("desktop.body")}>
        <Textarea rows={18} disabled={busy} value={text.markdown} onChange={event => change({...text,markdown:event.target.value})}/>
      </Field>
    </> : <ReportView key={report.revision} report={report} full />}
    <Dialog open={!!confirm} onClose={() => setConfirm(undefined)} tone="danger"
      title={confirm === "delete" ? t("business.delete") : t("desktop.adopt")}
      description={confirm === "delete" ? t("desktop.trashConfirm") : t("desktop.adoptConfirm")}
      footer={<>
        <Button disabled={busy} onClick={() => setConfirm(undefined)}>{t("common.cancel")}</Button>
        <Button loading={busy} variant="danger" onClick={() => void apply()}>
          {confirm === "delete" ? t("business.delete") : t("desktop.adopt")}
        </Button>
      </>} />
  </section>;
}
