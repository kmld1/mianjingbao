import {useCallback, useEffect, useRef, useState} from "react";
import {Button} from "@/components/ui/button";
import {Dialog} from "@/components/ui/dialog";
import {Field} from "@/components/ui/field";
import {Select} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {localizedError,useI18n} from "@/i18n";
import {businessIpc,coachIpc,type ProviderConfig} from "@/services/ipc";

export function onDevice(raw:string):boolean {
  try {
    const {hostname,protocol}=new URL(raw);
    return ["http:","https:"].includes(protocol) &&
      (/^127\.\d+\.\d+\.\d+$/.test(hostname) || ["localhost","[::1]"].includes(hostname));
  } catch {return false;}
}

export function PrivatePracticeButton() {
  const {t}=useI18n();
  const [open,setOpen]=useState(false);
  return <>
    <Button onClick={()=>setOpen(true)}>{t("desktop.privateStart")}</Button>
    {open && <PrivatePractice close={()=>setOpen(false)}/>}
  </>;
}

// Deliberately outside the workspace tab, draft and query-cache lifetimes.
export function PrivatePractice({close}:{close:()=>void}) {
  const {t,locale}=useI18n();
  const questions=[t("desktop.privateSample"),t("desktop.privateOther"),t("desktop.privateThird")];
  const [question,setQuestion]=useState(questions[0]);
  const [answer,setAnswer]=useState("");
  const [models,setModels]=useState<ProviderConfig[]>([]);
  const [providerId,setProvider]=useState("");
  const [result,setResult]=useState<{feedback:string;question:string}>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const request=useRef<string|null>(null);
  const cancel=useCallback(()=>{
    const id=request.current;
    request.current=null;
    if(id) void businessIpc.analyses.cancel(id).catch(()=>setError(t("business.saveFailed")));
    setBusy(false);
  },[t]);
  useEffect(()=>{
    let live=true;
    void businessIpc.ai.settings().then(({providers})=>{
      if(live) setModels(providers.filter(p=>p.enabled && p.networkScope!=="cloud" && onDevice(p.baseUrl)));
    }).catch(()=>{if(live) setError(t("business.loadFailed"));});
    const stop=()=>{cancel();close();};
    window.addEventListener("mjb:stop-audio",stop);
    return ()=>{live=false;cancel();window.removeEventListener("mjb:stop-audio",stop);};
  },[cancel,t]);
  const next=()=>questions[(questions.indexOf(question)+1)%questions.length];
  const follow=()=>{
    setQuestion(result?.question || next()); setAnswer(""); setResult(undefined); setError("");
  };
  const check=async()=>{
    if(!question.trim() || !answer.trim() || request.current) return;
    setError("");
    if(!providerId) {
      setResult({feedback:t("desktop.privateChecklist"),question:next()});
      return;
    }
    const id=crypto.randomUUID();
    request.current=id;
    setBusy(true);setResult(undefined);
    try {
      const reply=await coachIpc.temporary({requestId:id,providerId,question,answer,language:locale});
      if(request.current===id) setResult(reply);
    } catch(e) {
      if(request.current===id) setError(localizedError(e,t("business.loadFailed")));
    } finally {
      if(request.current===id){request.current=null; setBusy(false);}
    }
  };
  return <Dialog open title={t("desktop.privateTitle")} description={t("desktop.privateExplanation")}
    onClose={close} footer={<>
      <Button onClick={close}>{t("desktop.privateClose")}</Button>
      {busy ? <Button onClick={cancel}>{t("common.cancel")}</Button>:
        <Button onClick={follow} disabled={!!answer && !result}>{t(result?"desktop.privateFollow":"desktop.privateChange")}</Button>}
      <Button variant="primary" loading={busy} disabled={!question.trim() || !answer.trim() || !!result}
        onClick={()=>void check()}>{t("desktop.privateCheck")}</Button>
    </>}>
    <div className="mjb-coach-stack">
      <Field label={t("desktop.privateModel")} hint={providerId?t("desktop.privateHint"):!models.length?t("desktop.privateConfig"):undefined}>
        <Select disabled={busy} value={providerId} onChange={(e)=>{setProvider(e.target.value);setResult(undefined);}}
          options={[{value:"",label:t("desktop.privateOffline")},...models.map((p)=>({value:p.providerId,label:p.model+" · "+p.baseUrl}))]} />
      </Field>
      <Field label={t("desktop.privateRole")}>
        <Textarea spellCheck={false} autoComplete="off" rows={2} maxLength={600} value={question} readOnly={busy}
          onChange={(e)=>{setQuestion(e.target.value);setResult(undefined);}}/>
      </Field>
      <Field label={t("desktop.privateAnswer")}>
        <Textarea spellCheck={false} autoComplete="off" rows={5} maxLength={6000} value={answer} readOnly={busy}
          onChange={(e)=>{setAnswer(e.target.value);setResult(undefined);}}/>
      </Field>
      {busy && <span role="status">{t("desktop.privateBusy")}</span>}
      {error && <span role="alert" data-tone="danger">{error}</span>}
      {result && <p role="status">{result.feedback}</p>}
    </div>
  </Dialog>;
}
