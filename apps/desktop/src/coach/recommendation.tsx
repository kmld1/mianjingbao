import { Link } from "react-router-dom";
import type { CoachPlan, CoachView } from "@mianjingbao/contracts";
import { Select } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import type { Coach } from "./use-coach";
import "./coach.css";

export function CasePicker({coach, disabled}: {coach: Coach; disabled?: boolean}) {
  const en = useI18n().locale === "en";
  if (!coach.cases.length) return null;
  return <Select className="mjb-case-picker" aria-label={en ? "Current role" : "当前岗位"}
    value={coach.data?.caseId || ""} disabled={coach.busy || disabled}
    onChange={event => void coach.act({type: "select"}, event.target.value)}
    options={[
      {value: "", disabled: true, label: en ? "Choose a role" : "选择当前岗位"},
      ...coach.cases.map(item => ({value: item.id, label: [item.company, item.role].filter(Boolean).join(" · ")}))
    ]} />;
}

export function reason(plan: CoachPlan, en: boolean) {
  const why = {
    recurring: ["两次独立回答中都缺少具体依据。", "Two independent answers lacked specific evidence."],
    recheck: ["两次换题答得更清楚，最近一次又缺少依据，建议复查。", "After two successful transfers, the latest answer warrants a recheck."],
    single: ["目前只有一次表现可供参考，还需要换题验证。", "One observation so far. Check it on a different question."],
    spaced: ["连续两次在不同题目中说清了依据，可以拉长复测间隔。", "Two different questions showed evidence. Space out the next check."],
    mixed: ["近期证据不一致，先换题核对。", "Results vary. Try a new question before drawing a conclusion."],
    unverified: ["还需要更多独立作答。", "More independent answers needed."],
  }[plan.state];
  return why[en ? 1 : 0];
}

export function EvidenceLinks({view}: {view: CoachView}) {
  const {locale} = useI18n();
  const en = locale === "en";
  const {plan, evidence} = view;
  if (!view.enabled || !plan.sources.length) return null;
  return <details className="mjb-sources">
    <summary>{en ? "Why this question?" : "为什么推荐这道题"} · {plan.sources.length}</summary>
    <p>{reason(plan, en)}</p>
    {plan.sources.map(id => {
      const row = evidence.find(item => item.id === id);
      if (!row) return null;
      return <div key={id} className="mjb-source">
        <Link to={"/" + row.source + "/" + encodeURIComponent(row.taskId)}>
          {new Date(row.createdAt).toLocaleDateString(locale)} · {row.question}
        </Link>
        <p>{row.corrected ? (en ? "Your correction · " : "本人更正 · ") : ""}{row.answer}</p>
      </div>;
    })}
    {plan.dueAt && <p>{en ? "Next review" : "下次复测"} · {new Date(plan.dueAt).toLocaleDateString(locale)}</p>}
  </details>;
}
