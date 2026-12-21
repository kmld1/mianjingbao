import {useEffect, useMemo, useState} from "react";
import {Link, useNavigate} from "react-router-dom";
import type {CoachPractice, PracticeMethod, PracticeSource, ReportSource} from "@mianjingbao/contracts";
import {Button} from "@/components/ui/button";
import {Field} from "@/components/ui/field";
import {Input, Select} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {Dialog} from "@/components/ui/dialog";
import {useI18n, localizedError} from "@/i18n";
import {coachIpc, type ReportDocument} from "@/services/ipc";
import {useCoach, type Coach} from "./use-coach";
import {CasePicker} from "./recommendation";

export function methodName(method: PracticeMethod, en: boolean) {
  if (method === "outline") return en ? "Outline first" : "先概述，再追问";
  return en ? "Read an example first" : "先读示例，再作答";
}

export function MethodSteps({method, version}: {method: PracticeMethod; version: number}) {
  const en = useI18n().locale === "en";
  return <div className="mjb-coach">
    <strong>{methodName(method, en)} · v{version}</strong>
    <ol>
      {method === "outline" ? <>
        <li>{en ? "Summarize your own contribution in 60 seconds." : "用 60 秒概述你个人承担的工作。"}</li>
        <li>{en ? "Explain a decision and how you checked its effect." : "补答一个细节，解释决策和验证办法。"}</li>
      </> : <>
        <li>{en ? "Read the fictional example, then close it." : "先读下面的虚构示例，再收起。"}</li>
        <li>{en ? "Answer from your own experience with one supporting detail." : "换成自己的经历，写出一条可核实的依据。"}</li>
      </>}
      {version === 2 && <li>{en ? "Describe an alternative and what it would have cost." : "比较一个备选方案，说清取舍的代价。"}</li>}
      <li>{en ? "Try a different question the next day." : "隔天换一道题验证。"}</li>
    </ol>
    {method === "example" && <details><summary>{en ? "Fictional example" : "虚构示例"}</summary>
      <p>{en ? "Our team built a catalog. I wrote the import validator and replayed malformed rows to check error handling. I did not measure overall throughput." : "团队做了目录服务。我写的是导入校验，用一组格式异常的行复查错误处理。整体吞吐量没有测过。"}</p>
    </details>}
  </div>;
}

export function MethodPicker({coach, method, onChange}: {coach: Coach; method: PracticeMethod; onChange: (v: PracticeMethod) => void}) {
  const en = useI18n().locale === "en";
  return <Field label={en ? "Practice method" : "练习方式"}>
    <Select value={method} onChange={event => onChange(event.target.value as PracticeMethod)}
      options={coach.data?.methods.filter(item => item.enabled).map(item => ({
        value: item.id, label: methodName(item.id, en) + " · v" + item.version,
      })) ?? []} />
  </Field>;
}

interface ScheduleProps {
  source: PracticeSource;
  sourceId: string;
  initial: string;
  title: string;
  onClose: () => void;
  origins?: ReportSource[];
  caseId?: string;
  evidenceId?: string;
}

export function ScheduleDialog({source, sourceId, initial, title, onClose, origins, caseId, evidenceId}: ScheduleProps) {
  const {locale, t} = useI18n();
  const en = locale === "en";
  const navigate = useNavigate();
  const coach = useCoach(caseId ?? origins?.[0]?.caseId);
  const [quote, setQuote] = useState(initial);
  const [goal, setGoal] = useState(en ? "Clarify my role and how I verified the result" : "说清个人负责的部分和验证结果的办法");
  const [delayed, setDelayed] = useState(source === "outcome" || source === "debrief");
  const [mode, setMode] = useState<PracticeMethod>();
  const inferred = origins?.find(item => initial && [item.question, item.answer, item.feedback].some(text => text && (text.includes(initial) || initial.includes(text))));
  const [anchor, setAnchor] = useState(inferred?.id ?? (origins?.length === 1 ? origins[0].id : "") ?? "");
  const row = origins?.find(item => item.id === anchor);
  const method = mode || coach.data?.methods.find(item => item.enabled)?.id;
  const ready = !!coach.data?.caseId && !!method && !!quote.trim() && !!goal.trim() && (!origins?.[0]?.id || !!row);
  const start = async () => {
    if (!method || !ready) return;
    const task = await coach.act({type: "practice", source, sourceId, evidenceId: evidenceId || row?.id || undefined,
      quote: quote.trim(), goal: goal.trim(), method, delayed});
    if (task) {
      onClose();
      navigate(delayed ? "/dashboard" : "/training-center?task=" + encodeURIComponent(task));
    }
  };
  return <Dialog open title={title} onClose={() => { if (!coach.busy) onClose(); }} footer={<>
    <Button disabled={coach.busy} onClick={onClose}>{t("common.cancel")}</Button>
    <Button variant="primary" disabled={!ready} loading={coach.busy} onClick={() => void start()}>
      {delayed ? (en ? "Schedule for tomorrow" : "安排明天练习") : (en ? "Start practice" : "开始练习")}
    </Button>
  </>}>
    <div className="mjb-coach mjb-coach-stack">
      {origins && !origins.length ? <p>{en ? "No active source is linked to a role." : "本报告没有关联到岗位的有效来源。"}</p> :
        caseId || origins ? <strong>{coach.role?.company} · {coach.data?.role}</strong> :
          coach.cases.length ? <CasePicker coach={coach} /> :
            <Link to="/analysis">{en ? "Link a role first" : "先建立对应的岗位档案"}</Link>}
      <Field label={en ? "Exact excerpt" : "复盘原句"} hint={en ? "Up to 600 characters, exactly as written." : "请保留原文，最多 600 字。"}>
        <Textarea rows={3} value={quote} maxLength={600} onChange={event => setQuote(event.target.value)} />
      </Field>
      {origins?.[0]?.id && <Field label={en ? "Original question" : "对应的原题"}>
        <Select value={anchor} onChange={event => setAnchor(event.target.value)}
          options={[{value: "", label: en ? "Choose one round" : "选择对应轮次"},
            ...origins.map((item, index) => ({value: item.id || "", label: (index+1) + " · " + item.question}))]} />
      </Field>}
      {row && <blockquote>{row.answer}</blockquote>}
      <Field label={en ? "Goal for this practice" : "这次要练什么"}>
        <Input maxLength={240} value={goal} onChange={event => setGoal(event.target.value)} />
      </Field>
      {method ? <MethodPicker coach={coach} method={method} onChange={setMode} />
        : coach.data?.caseId && <Link to="/growth">{en ? "Enable a practice method" : "请先启用一种练法"}</Link>}
      <label className="mjb-coach-check"><input type="checkbox" checked={delayed} onChange={event => setDelayed(event.target.checked)} />
        {en ? "Review in 24 hours" : "24 小时后复测"}</label>
      {coach.error && <p role="alert" className="mjb-note" data-tone="danger">{coach.error}</p>}
    </div>
  </Dialog>;
}

export function ReportPractice({report, selection}: {report: ReportDocument; selection: string}) {
  const {locale,t} = useI18n();
  const en = locale === "en";
  const [origins, set] = useState<ReportSource[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title = en ? "Practice from an excerpt" : "从原句开始练习";
  const open = async () => {
    setBusy(true);
    setError("");
    try { set(await coachIpc.sources(report.id)); }
    catch (e) { setError(localizedError(e, t("business.loadFailed"))); }
    finally { setBusy(false); }
  };
  return <>
    <Button size="sm" loading={busy} disabled={report.externalModified} onClick={() => void open()}>{title}</Button>
    {origins && <ScheduleDialog source="report" sourceId={report.id} initial={selection}
      title={title} onClose={() => set(undefined)} origins={origins} />}
    {error && <span role="alert">{error}</span>}
  </>;
}

export function PracticeReview({coach, task, controls = true}: {coach: Coach; task: CoachPractice; controls?: boolean}) {
  const {locale} = useI18n();
  const en = locale === "en";
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<PracticeMethod>();
  const method = chosen || coach.data?.methods.find(item => item.enabled)?.id;
  const lineage = useMemo(() => {
    const recent = coach.data?.recent || [];
    const list = [task];
    while (list.length < 4) {
      const parent = recent.find(item => item.id === list[0].parentId);
      if (!parent || list.includes(parent)) break;
      list.unshift(parent);
    }
    return list;
  }, [task, coach.data]);
  useEffect(() => {setChosen(undefined);}, [task.id]);
  const transfer = async (delayed: boolean) => {
    if (!method) return;
    const id = await coach.act({type: "transfer", parentId: task.id, method, delayed});
    if (id) navigate(delayed ? "/dashboard" : "/training-center?task=" + encodeURIComponent(id));
  };
  return <div className="mjb-coach mjb-coach-stack">
    <blockquote>{task.quote}</blockquote>
    <p>{en ? "Practice goal" : "练习目标"} · {task.goal}</p>
    {task.sourceKind === "report" && <Link to={"/report/" + encodeURIComponent(task.sourceId)}>{en ? "Original report" : "回到原始复盘"}</Link>}
    {!task.completedAt && <>
      <MethodSteps method={task.method} version={task.version} />
      {Date.parse(task.dueAt) > Date.now() && <p className="mjb-note">{en ? "Review scheduled for" : "计划复测时间"} {new Date(task.dueAt).toLocaleString(locale)}</p>}
    </>}
    <details className="mjb-fold" open={!!task.completedAt}>
      <summary>{en ? "Compare answers" : "回答对照"}</summary>
      <div className="mjb-answers">
        {task.originalAnswer && <section>
          <h4>{en ? "Original answer" : "原回答"}</h4>
          <p className="mjb-coach-hint">{task.originalQuestion}</p>
          <p>{task.originalAnswer}</p>
        </section>}
        {lineage.filter(item => item.completedAt).map(item => <section key={item.id}>
          <h4><Link to={"/training/" + encodeURIComponent(item.id)}>{item.parentId
            ? (en ? "Transfer" : "换题回答") : (en ? "Rewrite" : "原题改写")}</Link> · {item.score} / 100</h4>
          <p className="mjb-coach-hint">{item.question}</p>
          <p>{item.answer}</p>
          {item.parentId && <p className="mjb-coach-hint">{item.comparable
            ? (item.score === item.previous ? (en ? "Unchanged. Add evidence." : "持平，下一次补充验证依据。")
              : item.score < item.previous ? (en ? "Lower. Recheck the weak point." : "分数下降，回看缺失的依据。")
              : (en ? "Higher on this question. Verify again later." : "本题分数更高，仍需延迟复测。"))
            : (en ? "Different scoring conditions. No direct comparison." : "评价条件不同，暂不比较得分。")}</p>}
        </section>)}
      </div>
    </details>
    {task.completedAt && controls && <>
      <div className="mjb-business-toolbar">
        <span>{methodName(task.method, en)} · v{task.version}</span>
        {([1, -1] as const).map(value => <Button size="sm" key={value} aria-pressed={task.feedback === value}
          disabled={coach.busy} variant={task.feedback === value ? "secondary" : "ghost"}
          onClick={() => void coach.act({type: "feedback", taskId: task.id, value: task.feedback === value ? 0 : value})}>
          {value === 1 ? (en ? "Helped" : "有帮助") : (en ? "Did not help" : "没帮助")}
        </Button>)}
      </div>
      {method && <>
        <MethodPicker coach={coach} method={method} onChange={setChosen} />
        <div className="mjb-business-toolbar">
          <Button disabled={coach.busy} onClick={() => void transfer(false)}>{en ? "New question now" : "现在换题"}</Button>
          <Button disabled={coach.busy} onClick={() => void transfer(true)}>{en ? "Schedule a new question" : "安排换题复测"}</Button>
        </div>
      </>}
    </>}
  </div>;
}
