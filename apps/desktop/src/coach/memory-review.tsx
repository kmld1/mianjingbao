import {useEffect, useRef, useState} from "react";
import {Link} from "react-router-dom";
import type {CoachAction, CoachView} from "@mianjingbao/contracts";
import {Button} from "@/components/ui/button";
import {Dialog} from "@/components/ui/dialog";
import {Field} from "@/components/ui/field";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {localizedError, useI18n} from "@/i18n";
import {businessIpc,coachIpc,desktopFiles,type CoachMemory} from "@/services/ipc";
import type {Coach} from "./use-coach";

type Review = Extract<CoachAction,{type:"review"}>;
type ReviewDecision = Review["decision"];
type Props = {coach:Coach; view:CoachView};
const pageSize=30;
const states:Record<string,string> = {
  candidate:"desktop.memoryCandidate",confirmed:"desktop.memoryConfirmed",
  disputed:"desktop.memoryRejected",expired:"desktop.memoryPaused",
};

// Keep imported text as literal Markdown, including embedded HTML or links.
function literal(text:string) {
  return text.replace(/\r\n?/g,"\n").split("\n").map((line)=>"    "+line).join("\n");
}
export function memoryDocument(heading:string,role:string,rows:CoachMemory[],t:(key:string)=>string) {
  const entries=rows.map(({item,sources,resumeVersion,quote,valid})=>{
    const blocks=[
      "## "+t(states[item.status] ?? "desktop.memoryUnavailable")+" · "+item.updatedAt.slice(0,10).replace(/[^0-9-]/g,""),
      literal(item.content),
    ];
    if(!valid) blocks.push(t("desktop.memoryUnavailable"));
    if(quote && resumeVersion) blocks.push(t("desktop.resumeVersion"),literal(resumeVersion+"\n"+quote));
    for(const source of sources) blocks.push(t("desktop.memorySource"),literal([source.time,source.question,source.answer].filter(Boolean).join("\n")));
    return blocks.join("\n\n");
  });
  return ["# "+heading,literal(role),...entries].join("\n\n")+"\n";
}

export function CitationEditor({coach,view,initial="",done}:{initial?:string;done:()=>void}&Props) {
  const {t,locale}=useI18n();
  const [source,setSource]=useState("");
  const [quote,setQuote]=useState("");
  const [statement,setStatement]=useState(initial);
  const [error,setError]=useState("");
  const original=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{
    if(!view.resumeId) return;
    let live=true;
    void businessIpc.resumes.get(view.resumeId).then((resume)=>{
      if(live) setSource(resume.content);
    }).catch((err)=>{if(live) setError(localizedError(err,t("business.loadFailed")));});
    return ()=>{live=false;};
  },[view.resumeId,view.resumeVersion,t]);
  const save=async()=>{
    if(await coach.act({type:"cite",quote,statement,resumeVersion:view.resumeVersion})!==undefined) done();
  };
  const valid=Boolean(quote.trim() && source.includes(quote.trim()) && statement.trim());
  return <Dialog open title={initial?t("desktop.whichPassage"):t("desktop.resumeFact")}
    description={t("desktop.citeHint")} onClose={done}
    footer={<>
      <Button disabled={coach.busy} onClick={done}>{t("common.cancel")}</Button>
      <Button variant="primary" disabled={!valid || !view.enabled} loading={coach.busy} onClick={()=>void save()}>{t("desktop.resumeConfirm")}</Button>
    </>}>
    {!view.resumeId ? <Link to="/analysis">{t("desktop.resumeAdd")}</Link>:<div className="mjb-coach-stack">
      <Field label={t("desktop.resumeVersion")+" · "+new Date(view.resumeVersion).toLocaleString(locale)}>
        <Textarea ref={original} rows={5} value={source} readOnly onSelect={()=>{
          const el=original.current;
          if(el && el.selectionEnd>el.selectionStart) setQuote(el.value.slice(el.selectionStart,el.selectionEnd).slice(0,500));
        }} />
      </Field>
      <Field label={t("desktop.resumeQuote")}>
        <Textarea rows={2} maxLength={500} value={quote} onChange={(e)=>setQuote(e.target.value)} />
      </Field>
      <Field label={t("desktop.resumeClaim")}>
        <Textarea rows={3} maxLength={500} value={statement} onChange={(e)=>setStatement(e.target.value)} />
      </Field>
    </div>}
    {(error || coach.error) && <p role="alert" className="mjb-note" data-tone="danger">{error || coach.error}</p>}
  </Dialog>;
}

function Origin({row}:{row:CoachMemory}) {
  const {t,locale}=useI18n();
  if(!row.sources.length && !row.resumeId) return null;
  return <details className="mjb-sources">
    <summary>{t("desktop.memorySource")}</summary>
    {row.resumeId && <div className="mjb-source">
      <Link to={"/resume/"+encodeURIComponent(row.resumeId)}>{t("desktop.resumeVersion")} · {row.resumeVersion && new Date(row.resumeVersion).toLocaleString(locale)}</Link>
      <p>{row.quote}</p>
    </div>}
    {row.sources.map((source)=><div key={source.id} className="mjb-source">
      {["interview","training"].includes(source.kind) ?
        <Link to={"/"+source.kind+"/"+encodeURIComponent(source.taskId)}>{source.question || new Date(source.time).toLocaleString(locale)}</Link>
        : <p>{source.question || new Date(source.time).toLocaleString(locale)}</p>}
      <p>{source.answer}</p>
    </div>)}
  </details>;
}

type Pending = {rows:CoachMemory[];decision:ReviewDecision;content:string};
export function MemoryReview({coach,view,correction,clearCorrection}:Props&{correction:string;clearCorrection:()=>void}) {
  const {t,locale}=useI18n();
  const [search,setSearch]=useState("");
  const [unassigned,setUnassigned]=useState(!view.caseId);
  const [offset,setOffset]=useState(0);
  const [rows,setRows]=useState<CoachMemory[]>([]);
  const [pending,setPending]=useState<Pending>();
  const [checked,setChecked]=useState<Set<string>>(new Set());
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [loading,setLoading]=useState(true);
  const [exporting,setExporting]=useState(false);
  const [citation,setCitation]=useState(false);
  const live=useRef(0);

  useEffect(()=>{
    const ticket=++live.current;
    setChecked(new Set()); setError(""); setLoading(true); setRows([]); setPending(undefined);
    const timer=window.setTimeout(()=>{
      void coachIpc.memories(view,search,offset,unassigned).then((items)=>{
        if(ticket!==live.current) return;
        if(!items.length && offset>0) {setOffset(Math.max(0,offset-pageSize));return;}
        setRows(items);
      }).catch((e)=>{
        if(ticket===live.current) setError(localizedError(e,t("business.loadFailed")));
      }).finally(()=>{if(ticket===live.current) setLoading(false);});
    },search ? 140:0);
    return ()=>{live.current++; window.clearTimeout(timer);};
  },[view,search,offset,unassigned,t]);
  const visible=rows.slice(0,pageSize);
  const selected=visible.filter(({item})=>checked.has(item.id));
  const busy=coach.busy || loading || exporting;
  const review=async({rows,decision,content}:Pending)=>{
    if(busy || !rows.length) return;
    const ids=rows.map(({item})=>item.id);
    const result=decision==="confirm" && !unassigned && view.enabled
      ? await coach.act({type:"confirm",ids})
      : await coach.act({type:"review",ids,decision,content,unassigned});
    if(result!==undefined) {
      setPending(undefined);setNotice(t("desktop.memoryUpdated"));clearCorrection();
    }
  };
  const edit=(row:CoachMemory,decision:ReviewDecision)=>{
    const action={rows:[row],decision,content:correction || row.item.content};
    if(decision==="correct" || decision==="delete") setPending(action);
    else void review(action);
  };
  const exportRows=async()=>{
    const ticket=live.current;
    setExporting(true);setError("");setNotice("");
    try {
      const items:CoachMemory[]=[];
      for(;;){
        const next=await coachIpc.memories(view,search,items.length,unassigned);
        if(ticket!==live.current) return;
        items.push(...next.slice(0,pageSize));
        if(next.length<=pageSize) break;
      }
      const title=t("desktop.coachMemory");
      const doc=memoryDocument(title,unassigned?t("desktop.memoryUnassigned"):view.role,items,t);
      if(new Blob([doc]).size>16*1024*1024) {setError(t("desktop.exportLimit"));return;}
      if(await desktopFiles.export(title,doc)) setNotice(t("desktop.memoryExportDone"));
    } catch(e) {setError(localizedError(e,t("business.saveFailed")));}
    finally {setExporting(false);}
  };

  return <div className="mjb-coach-stack">
    <p className="mjb-note">{t("desktop.memoryHint")}</p>
    {correction && <div className="mjb-source" role="status">
      <strong>{t("desktop.whichMemory")}</strong><p>{correction}</p>
      <Button onClick={clearCorrection}>{t("common.cancel")}</Button>
    </div>}
    <Field label={t("desktop.memorySearch")}>
      <Input type="search" maxLength={256} value={search} disabled={exporting}
        onChange={(e)=>{setSearch(e.target.value);setOffset(0);setNotice("");}} />
    </Field>
    {view.caseId && <label className="mjb-coach-check">
      <input type="checkbox" checked={unassigned} disabled={exporting} onChange={(e)=>{
        setUnassigned(e.target.checked); setSearch(""); setOffset(0); setNotice("");clearCorrection();
      }} />{t("desktop.memoryUnassigned")}
    </label>}
    <div className="mjb-business-toolbar">
      {!unassigned && view.enabled && <Button disabled={busy} onClick={()=>setCitation(true)}>{t("desktop.resumeFact")}</Button>}
      <Button loading={exporting} disabled={busy || !rows.length} onClick={()=>void exportRows()}>{t("desktop.memoryExport")}</Button>
      {!!selected.length && <>
        <Button disabled={busy || !selected.every(({item,valid})=>valid && item.status==="candidate")}
          onClick={()=>void review({rows:selected,decision:"confirm",content:""})}>
          {t("desktop.confirmSelected")} · {selected.length}
        </Button>
        <Button disabled={busy} variant="danger" onClick={()=>setPending({rows:selected,decision:"delete",content:""})}>
          {t("desktop.deleteSelected")} · {selected.length}
        </Button>
      </>}
    </div>
    {notice && <p role="status" className="mjb-note">{notice}</p>}
    {error && <p role="alert" className="mjb-note" data-tone="danger">{error}</p>}
    {loading ? <p aria-busy="true">{t("common.loading")}</p>:!error && !rows.length &&
      <p className="mjb-note">{t("desktop.memoryNoMatches")}</p>}
    {visible.map((row)=>{
      const {item,valid}=row;
      const paused=item.status==="expired";
      const excluded=item.status==="disputed";
      return <article className="mjb-coach-row" key={item.id}>
        <label className="mjb-coach-check">
          <input type="checkbox" checked={checked.has(item.id)} disabled={busy}
            onChange={(e)=>{
              const next=new Set(checked);
              if(e.target.checked) next.add(item.id); else next.delete(item.id);
              setChecked(next);
            }}/>
          <strong>{item.content}</strong>
        </label>
        <p className="mjb-note">{t(states[item.status] ?? "desktop.memoryUnavailable")} · {new Date(item.updatedAt).toLocaleDateString(locale)}</p>
        {!valid && <p className="mjb-note" data-tone="warning">{t("desktop.memoryUnavailable")}</p>}
        <Origin row={row}/>
        <div className="mjb-business-toolbar">
          {valid && item.status==="candidate" && <Button size="sm" disabled={busy} onClick={()=>edit(row,"confirm")}>{t("business.memoryConfirm")}</Button>}
          {valid && <Button size="sm" disabled={busy} onClick={()=>edit(row,"correct")}>{t("business.memoryCorrect")}</Button>}
          {valid && !excluded && <Button size="sm" disabled={busy} onClick={()=>edit(row,paused?"resume":"pause")}>
            {t(paused?"desktop.memoryResume":"business.memoryPause")}</Button>}
          {!excluded && !paused && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>edit(row,"reject")}>{t("desktop.memoryReject")}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={()=>edit(row,"delete")}>{t("business.memoryDelete")}</Button>
        </div>
      </article>;
    })}
    {(offset>0 || rows.length>pageSize) && <div className="mjb-business-toolbar">
      <Button disabled={busy || offset===0} onClick={()=>setOffset(offset-pageSize)}>{t("desktop.newerPage")}</Button>
      <Button disabled={busy || rows.length<=pageSize} onClick={()=>setOffset(offset+pageSize)}>{t("desktop.olderPage")}</Button>
    </div>}
    {citation && <CitationEditor coach={coach} view={view} initial={correction} done={()=>{setCitation(false);clearCorrection();}}/>}
    {pending && <Dialog open tone={pending.decision==="delete"?"danger":"default"}
      onClose={()=>{if(!coach.busy) setPending(undefined);}}
      title={t(pending.decision==="delete"?"desktop.deleteSelected":"business.memoryCorrect")}
      description={t(pending.decision==="delete"?"desktop.deleteImpact":"desktop.correctExplanation")}
      footer={<>
        <Button disabled={coach.busy} onClick={()=>setPending(undefined)}>{t("common.cancel")}</Button>
        <Button loading={coach.busy} disabled={busy || (pending.decision==="correct" && !pending.content.trim())}
          variant={pending.decision==="delete"?"danger":"primary"} onClick={()=>void review(pending)}>
          {t(pending.decision==="delete"?"business.memoryDelete":"business.save")}
        </Button>
      </>}>
      <ul>{pending.rows.map(({item})=><li key={item.id}>{item.content}</li>)}</ul>
      {pending.decision==="correct" && <Field label={t("business.memoryCorrect")}>
        <Textarea rows={4} maxLength={2000} value={pending.content} onChange={(e)=>setPending({...pending,content:e.target.value})}/>
      </Field>}
      {coach.error && <p role="alert">{coach.error}</p>}
    </Dialog>}
  </div>;
}
