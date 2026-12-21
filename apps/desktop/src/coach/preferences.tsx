import {useState} from "react";
import {Link} from "react-router-dom";
import type {CoachPreferences,CoachView} from "@mianjingbao/contracts";
import {Button} from "@/components/ui/button";
import {Field} from "@/components/ui/field";
import {Input,Select} from "@/components/ui/input";
import {useI18n} from "@/i18n";
import {methodName,MethodSteps} from "./practice";
import type {Coach} from "./use-coach";

interface Props {coach:Coach;view:CoachView;notify:(text:string)=>void}

export function PreferenceEditor({coach,view,notify}:Props) {
  const {t,locale}=useI18n();
  const [value,setValue]=useState(view.preferences);
  const edit=(next:Partial<CoachPreferences>)=>setValue(v=>({...v,...next}));
  const field=(key:keyof Pick<CoachPreferences,"style"|"language"|"intensity"|"length">, label:string, choices:string[][])=>
    <Field label={label}>
      <Select value={value[key]} disabled={coach.busy}
        options={[{value:"",label:t("desktop.prefAuto")},...choices.map(([id,text])=>({value:id,label:text}))]}
        onChange={e=>edit({[key]:e.target.value})}/>
    </Field>;
  const save=async()=>{
    if(await coach.act({type:"save",preferences:value})!==undefined) notify(t("desktop.preferencesSaved"));
  };
  return <div className="mjb-coach-stack">
    <div className="mjb-coach-fields">
      <Field label={t("desktop.prefDate")}>
        <Input type="date" value={value.interviewDate} disabled={coach.busy}
          onChange={e=>edit({interviewDate:e.target.value})} />
      </Field>
      <Field label={t("desktop.prefMinutes")}>
        <Input type="number" min={1} max={1440} step={1} placeholder={t("desktop.prefAuto")} value={value.minutes || ""}
          disabled={coach.busy} onChange={e=>edit({minutes:Number(e.target.value)})} />
      </Field>
      {field("language",t("desktop.prefLanguage"),[["zh-CN","简体中文"],["en","English"]])}
      {field("length",t("desktop.prefLength"),[["concise",t("desktop.prefConcise")],["detailed",t("desktop.prefDetailed")]])}
      {field("intensity",t("desktop.prefIntensity"),[
        ["gentle",t("desktop.prefGentle")],["normal",t("desktop.prefNormal")],["intense",t("desktop.prefIntense")],
      ])}
      {field("style",t("desktop.prefStyle"),view.methods.filter(m=>m.enabled).map(m=>[m.id,methodName(m.id,locale==="en")]))}
    </div>
    <label className="mjb-coach-check">
      <input type="checkbox" checked={value.waitForAnswer} disabled={coach.busy}
        onChange={e=>edit({waitForAnswer:e.target.checked})}/>
      {t("desktop.prefWait")}
    </label>
    <div className="mjb-business-toolbar">
      <Button disabled={coach.busy || !Number.isInteger(value.minutes) || value.minutes<0 || value.minutes>1440 ||
        JSON.stringify(view.preferences)===JSON.stringify(value)} onClick={()=>void save()}>{t("desktop.savePrefs")}</Button>
    </div>
  </div>;
}

const stateLabel = {disabled:"desktop.methodDisabled",unverified:"desktop.methodUnverified",
  supported:"desktop.methodSupported",demoted:"desktop.methodDemoted"};

export function MethodList({coach,view,notify}:Props) {
  const {t}=useI18n();
  return <>
    <p className="mjb-note">{t("desktop.methodNotes")}</p>
    {view.methods.map((method,i)=>{
      const update=async(version:number,enabled:boolean)=>{
        if(await coach.act({type:"method",method:method.id,version,enabled})!==undefined) notify(t("desktop.methodSaved"));
      };
      return <div key={method.id} className="mjb-coach-row">
        <MethodSteps method={method.id} version={method.version}/>
        <p>{t(method.id==="outline"?"desktop.methodOutlineHint":"desktop.methodExampleHint")}</p>
        <p className="mjb-note">{t(stateLabel[method.state])}
          {i===0 && method.enabled && (method.state==="supported" || view.preferences.style===method.id) &&
            " · "+t("desktop.methodPriority")}
        </p>
        {method.results.length>0 && <details className="mjb-sources">
          <summary>{t("desktop.methodResult")} · {method.results.length}</summary>
          <ol>{method.results.map(row=><li key={row.taskId}>
            <Link to={"/training/"+encodeURIComponent(row.taskId)}>
              {t(row.delayed?"desktop.methodDelayed":"desktop.methodImmediate")} · {row.delta>0?"+":""}{row.delta}
            </Link>
            {row.feedback!==0 && " · "+t("desktop.methodFeedback")+" "+(row.feedback>0?"+1":"−1")}
          </li>)}</ol>
        </details>}
        <div className="mjb-business-toolbar">
          <Button size="sm" disabled={coach.busy || !method.enabled}
            onClick={()=>void update(method.version===1?2:1,method.enabled)}>
            {t(method.version===1?"desktop.methodUpgrade":"desktop.methodRollback")}
          </Button>
          <Button size="sm" disabled={coach.busy} onClick={()=>void update(method.version,!method.enabled)}>
            {t(method.enabled?"desktop.methodDisable":"desktop.methodEnable")}
          </Button>
        </div>
      </div>;
    })}
  </>;
}
