import {useRef,useState} from "react";
import {Link} from "react-router-dom";
import type {CoachView} from "@mianjingbao/contracts";
import {Button} from "@/components/ui/button";
import {Dialog} from "@/components/ui/dialog";
import {Field} from "@/components/ui/field";
import {Input} from "@/components/ui/input";
import {useI18n} from "@/i18n";
import {MemoryReview} from "./memory-review";
import {MethodList,PreferenceEditor} from "./preferences";
import {PrivatePractice} from "./private-practice";
import {CasePicker,EvidenceLinks} from "./recommendation";
import {PracticeReview} from "./practice";
import {improvedLastWeek,understandRequest} from "./requests";
import {useCoach,type Coach} from "./use-coach";

export function CoachPanel() {
  const coach=useCoach();
  const {t}=useI18n();
  return <>
    {!coach.data && !coach.error && <p aria-busy="true">{t("common.loading")}</p>}
    {coach.data && <Controls key={coach.data.libraryId+"-"+coach.data.caseId} coach={coach} view={coach.data}/>}
    {coach.error && <p role="alert" className="mjb-note" data-tone="danger">{coach.error}</p>}
  </>;
}

function Controls({coach,view}:{coach:Coach;view:CoachView}) {
  const {t}=useI18n();
  const [input,setInput]=useState("");
  const [notice,setNotice]=useState("");
  const [correction,setCorrection]=useState("");
  const [temporary,setTemporary]=useState(false);
  const [forget,setForget]=useState(false);
  const [showWeek,setShowWeek]=useState(false);
  const [review,setReview]=useState(false);
  const memory=useRef<HTMLDetailsElement>(null);
  const hasRole=!!view.caseId;
  const improvements=showWeek?improvedLastWeek(view.recent):[];
  const resetPrefs=async()=>{
    if(await coach.act({type:"forget"})!==undefined){
      setNotice(t("desktop.forgottenPrefs"));
      setForget(false);
    }
  };
  const process=async()=>{
    const text=input.trim();
    if(!text || coach.busy) return;
    setNotice(""); setCorrection(""); setShowWeek(false);
    const intent=understandRequest(text);
    if(intent==="private") {setInput("");setTemporary(true);return;}
    if(!hasRole) {setNotice(t("desktop.roleFirst"));return;}
    if(intent==="help") {setNotice(t("desktop.requestHelp"));return;}
    setInput("");
    if(intent==="forget") {setForget(true);return;}
    if(intent==="week") {setShowWeek(true);return;}
    if(intent==="correct") {
      setCorrection(text);setReview(true);
      if(memory.current) memory.current.open=true;
      requestAnimationFrame(()=>memory.current?.scrollIntoView({block:"nearest"}));
      return;
    }
    const preferences={...view.preferences};
    if(intent==="wait") preferences.waitForAnswer=true;
    if(intent==="concise") preferences.length="concise";
    if(await coach.act({type:"save",preferences})!==undefined) setNotice(t("desktop.preferencesSaved"));
  };
  return <div className="mjb-coach mjb-coach-stack">
    <div className="mjb-business-toolbar">
      <CasePicker coach={coach}/>
      <label className="mjb-coach-check">
        <input type="checkbox" checked={view.enabled} disabled={coach.busy} onChange={(e)=>{
          setNotice("");setCorrection("");setShowWeek(false);
          void coach.act({type:"enable",enabled:e.target.checked});
        }}/>
        {t("desktop.personalize")}
      </label>
      <Button size="sm" onClick={()=>setTemporary(true)}>{t("desktop.privateStart")}</Button>
    </div>
    <p className="mjb-note">{t("desktop.optInHint")}</p>
    {!hasRole && <p>{t("desktop.roleFirst")} <Link to="/analysis">{t("desktop.createProfile")}</Link></p>}
    {view.enabled && <EvidenceLinks view={view}/>}
    <Field label={t("desktop.localRequests")} hint={t("desktop.requestHint")}>
      <div className="mjb-path-field">
        <Input autoComplete="off" maxLength={500} disabled={coach.busy} value={input} onChange={(e)=>setInput(e.target.value)}
          onKeyDown={(e)=>{
            if(e.key==="Enter" && !e.nativeEvent.isComposing && e.keyCode!==229){
              e.preventDefault();void process();
            }
          }}/>
        <Button disabled={coach.busy || !input.trim()} onClick={()=>void process()}>{t("desktop.requestGo")}</Button>
      </div>
    </Field>
    {notice && <p className="mjb-note" role="status">{notice}</p>}
    {showWeek && <section aria-live="polite">
      <h3>{t("desktop.lastWeekTitle")}</h3>
      <p className="mjb-note">{t(improvements.length?"desktop.lastWeekNote":"desktop.lastWeekEmpty")}</p>
      {improvements.map(row=><PracticeReview key={row.id} coach={coach} task={row} controls={false}/>)}
    </section>}
    {hasRole && <details className="mjb-fold">
      <summary>{t("desktop.prefHeading")}</summary>
      <PreferenceEditor key={JSON.stringify(view.preferences)} coach={coach} view={view} notify={setNotice}/>
      <Button variant="ghost" disabled={coach.busy} onClick={()=>setForget(true)}>{t("desktop.forgetPrefs")}</Button>
    </details>}
    <details ref={memory} open={review} className="mjb-fold" onToggle={(e)=>setReview(e.currentTarget.open)}>
      <summary>{t("desktop.memoryReview")}{view.memoryIds.length>0 && " · "+view.memoryIds.length+(view.memoryIds.length===500?"+":"")}</summary>
      {review && <MemoryReview coach={coach} view={view} correction={correction} clearCorrection={()=>setCorrection("")}/>}
    </details>
    {hasRole && view.enabled && <>
      <details className="mjb-fold">
        <summary>{t("desktop.trainingMethods")}</summary>
        <MethodList coach={coach} view={view} notify={setNotice}/>
      </details>
      {!!view.recent.length && <details className="mjb-fold">
        <summary>{t("desktop.recentReview")}</summary>
        {view.recent.slice(0,5).map(row=><PracticeReview key={row.id} coach={coach} task={row}/>)}
      </details>}
    </>}
    <p className="mjb-note">{t("desktop.privacyBoundary")}</p>
    {temporary && <PrivatePractice close={()=>setTemporary(false)}/>}
    {forget && <Dialog open title={t("desktop.forgetPrefs")+" · "+view.role} description={t("desktop.forgetImpact")}
      tone="danger" onClose={()=>setForget(false)} footer={<>
        <Button disabled={coach.busy} onClick={()=>setForget(false)}>{t("common.cancel")}</Button>
        <Button variant="danger" loading={coach.busy} onClick={()=>void resetPrefs()}>{t("desktop.forgetPrefs")}</Button>
      </>}>
      {coach.error && <p role="alert">{coach.error}</p>}
    </Dialog>}
  </div>;
}
